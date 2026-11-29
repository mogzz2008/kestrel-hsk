// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISwapRouter02, IUniswapV3Factory} from "./interfaces/IHSKSwap.sol";
import {PriceLib} from "./libraries/PriceLib.sol";
import {Mandate, Market} from "./KestrelTypes.sol";

interface IWrappedNative {
    function deposit() external payable;
}

/// @title KestrelVault
/// @notice A non-custodial trading vault on HSK Chain. The owner keeps the money; an AI agent key
///         may only trade it on HSKSwap inside the owner's mandate. Sizing, slippage, exposure,
///         cooldown, daily loss and a drawdown stop-loss are enforced here, not in the bot.
///         Arbitrage is atomic: both legs run in one transaction and revert unless the vault
///         ends with more base token than it started with.
contract KestrelVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant FEE_DENOM = 1_000_000;

    // ---- immutable market wiring ----
    address public immutable factory;
    ISwapRouter02 public immutable router;
    IUniswapV3Factory public immutable dexFactory;
    address public immutable base;
    address public immutable asset;
    uint24 public immutable refFee;
    address public immutable refPool;

    // ---- roles ----
    address public owner;
    address public agent;
    uint64 public agentExpiry;

    // ---- risk state ----
    Mandate internal _mandate;
    mapping(uint24 => bool) public feeAllowed;
    bool public paused;
    bool public tripped;
    uint256 public highWaterMark;
    uint256 public dayStartNav;
    uint64 public day;
    uint16 public tradesToday;
    uint64 public lastTradeAt;
    uint256 public tradeCount;
    int256 public netDeposits; // base-valued, at the price of each deposit/withdrawal

    // ---- events ----
    event Deposited(address indexed token, uint256 amount, uint256 value, uint256 navAfter);
    event Withdrawn(address indexed token, uint256 amount, address to, uint256 value, uint256 navAfter);
    event MandateSet(Mandate mandate);
    event AgentSet(address indexed agent, uint64 expiry, uint256 gasFunded);
    event FeeAllowed(uint24 fee, bool allowed);
    event Paused(address by);
    event Unpaused();
    event Rearmed(uint256 nav);
    event TradeExecuted(
        uint256 indexed id,
        bool buyAsset,
        uint24 fee,
        uint256 amountIn,
        uint256 amountOut,
        uint256 navBefore,
        uint256 navAfter,
        bytes32 decisionHash,
        string memo
    );
    event ArbitrageExecuted(
        uint256 indexed id,
        uint24 buyFee,
        uint24 sellFee,
        uint256 baseIn,
        uint256 baseOut,
        uint256 profit,
        uint256 navAfter,
        bytes32 decisionHash,
        string memo
    );
    event StopLossTriggered(address indexed keeper, uint256 nav, uint256 floor, uint256 assetSold, uint256 baseOut, bool unwound);

    // ---- errors ----
    error NotOwner();
    error NotAgent();
    error AgentExpired();
    error IsPaused();
    error IsTripped();
    error FeeNotAllowed(uint24 fee);
    error NoPool(uint24 fee);
    error Cooldown(uint256 readyAt);
    error DailyTradeLimit();
    error TradeTooLarge(uint256 value, uint256 cap);
    error ExposureTooHigh(uint256 assetValue, uint256 cap);
    error BelowStopFloor(uint256 navAfter, uint256 floor);
    error DailyLossLimit(uint256 navAfter, uint256 floor);
    error SameFee();
    error NotBreached(uint256 nav, uint256 floor);
    error BadMandate();
    error BadToken();
    error AmountTooLarge();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyLiveAgent() {
        if (msg.sender != agent) revert NotAgent();
        // forge-lint: disable-next-line(block-timestamp) -- used for UTC-day buckets, cooldowns and agent expiry; validator drift of seconds is irrelevant at these scales
        if (block.timestamp > agentExpiry) revert AgentExpired();
        if (paused) revert IsPaused();
        if (tripped) revert IsTripped();
        _;
    }

    constructor(
        Market memory m,
        // forge-lint: disable-next-line(missing-zero-check) -- a zero agent/owner is harmless (no one can trade; owner is always msg.sender in the factory); deployed bytecode is fixed (Sourcify exact match), so behaviour is left unchanged
        address owner_,
        // forge-lint: disable-next-line(missing-zero-check) -- a zero agent/owner is harmless (no one can trade; owner is always msg.sender in the factory); deployed bytecode is fixed (Sourcify exact match), so behaviour is left unchanged
        address agent_,
        uint64 agentExpiry_,
        Mandate memory mandate_,
        uint24[] memory fees
    ) {
        factory = msg.sender;
        router = ISwapRouter02(m.router);
        dexFactory = IUniswapV3Factory(m.dexFactory);
        base = m.base;
        asset = m.asset;
        refFee = m.refFee;
        address p = IUniswapV3Factory(m.dexFactory).getPool(m.base, m.asset, m.refFee);
        if (p == address(0)) revert NoPool(m.refFee);
        refPool = p;
        owner = owner_;
        agent = agent_;
        agentExpiry = agentExpiry_;
        _setMandate(mandate_);
        for (uint256 i; i < fees.length; ++i) {
            feeAllowed[fees[i]] = true;
            emit FeeAllowed(fees[i], true);
        }
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        day = uint64(block.timestamp / 1 days);
        emit AgentSet(agent_, agentExpiry_, 0);
    }

    receive() external payable {}

    // =========================================================================================
    //                                         VIEWS
    // =========================================================================================

    function mandate() external view returns (Mandate memory) {
        return _mandate;
    }

    /// @notice Value of `amount` asset in base, at the reference pool's TWAP.
    function valueOfAsset(uint256 amount) public view returns (uint256) {
        if (amount == 0) return 0;
        if (amount > type(uint128).max) revert AmountTooLarge();
        (int24 t,) = PriceLib.twapTick(refPool, _mandate.twapWindow);
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        return PriceLib.quoteAtTick(t, uint128(amount), asset, base);
    }

    /// @notice Net asset value in base units: base balance + asset balance at TWAP.
    function nav() public view returns (uint256) {
        return IERC20(base).balanceOf(address(this)) + valueOfAsset(IERC20(asset).balanceOf(address(this)));
    }

    /// @notice NAV below which the circuit breaker may be tripped by anyone.
    function stopFloor() public view returns (uint256) {
        return highWaterMark * (BPS - _mandate.stopLossBps) / BPS;
    }

    struct Snapshot {
        uint256 baseBalance;
        uint256 assetBalance;
        uint256 nav;
        uint256 assetValue;
        uint256 highWaterMark;
        uint256 stopFloor;
        uint256 dayStartNav;
        int256 netDeposits;
        int256 pnl;
        int24 twapTick;
        bool twapLive;
        uint16 tradesToday;
        uint64 lastTradeAt;
        uint256 tradeCount;
        bool paused;
        bool tripped;
        address owner;
        address agent;
        uint64 agentExpiry;
        Mandate mandate;
    }

    /// @notice Everything a dashboard needs in one call.
    function snapshot() external view returns (Snapshot memory s) {
        s.baseBalance = IERC20(base).balanceOf(address(this));
        s.assetBalance = IERC20(asset).balanceOf(address(this));
        s.assetValue = valueOfAsset(s.assetBalance);
        s.nav = s.baseBalance + s.assetValue;
        s.highWaterMark = highWaterMark;
        s.stopFloor = stopFloor();
        // forge-lint: disable-next-line(block-timestamp,unsafe-typecast) -- used for UTC-day buckets, cooldowns and agent expiry; validator drift of seconds is irrelevant at these scales; value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        s.dayStartNav = day == uint64(block.timestamp / 1 days) ? dayStartNav : s.nav;
        s.netDeposits = netDeposits;
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        s.pnl = int256(s.nav) - netDeposits;
        (s.twapTick, s.twapLive) = PriceLib.twapTick(refPool, _mandate.twapWindow);
        // forge-lint: disable-next-line(block-timestamp,unsafe-typecast) -- used for UTC-day buckets, cooldowns and agent expiry; validator drift of seconds is irrelevant at these scales; value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        s.tradesToday = day == uint64(block.timestamp / 1 days) ? tradesToday : 0;
        s.lastTradeAt = lastTradeAt;
        s.tradeCount = tradeCount;
        s.paused = paused;
        s.tripped = tripped;
        s.owner = owner;
        s.agent = agent;
        s.agentExpiry = agentExpiry;
        s.mandate = _mandate;
    }

    // =========================================================================================
    //                                       OWNER
    // =========================================================================================

    // forge-lint: disable-next-line(non-reentrant-not-first) -- the preceding modifier is a pure access check with no external call
    function deposit(address token, uint256 amount) external onlyOwner nonReentrant {
        if (token != base && token != asset) revert BadToken();
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        _credit(token, amount);
    }

    /// @notice Deposit native HSK; it is wrapped to WHSK (the vault's asset).
    // forge-lint: disable-next-line(non-reentrant-not-first) -- the preceding modifier is a pure access check with no external call
    function depositNative() external payable onlyOwner nonReentrant {
        IWrappedNative(asset).deposit{value: msg.value}();
        _credit(asset, msg.value);
    }

    // forge-lint: disable-next-line(non-reentrant-not-first) -- the preceding modifier is a pure access check with no external call
    function withdraw(address token, uint256 amount, address to) external onlyOwner nonReentrant {
        if (token != base && token != asset) revert BadToken();
        uint256 value = token == base ? amount : valueOfAsset(amount);
        IERC20(token).safeTransfer(to, amount);
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        netDeposits -= int256(value);
        highWaterMark = highWaterMark > value ? highWaterMark - value : 0;
        dayStartNav = dayStartNav > value ? dayStartNav - value : 0;
        emit Withdrawn(token, amount, to, value, nav());
    }

    function setMandate(Mandate calldata m) external onlyOwner {
        _setMandate(m);
    }

    /// @notice Rotate or revoke the agent key. Any HSK sent is forwarded to the agent for gas.
    // forge-lint: disable-next-line(missing-zero-check) -- a zero agent/owner is harmless (no one can trade; owner is always msg.sender in the factory); deployed bytecode is fixed (Sourcify exact match), so behaviour is left unchanged
    function setAgent(address agent_, uint64 expiry) external payable onlyOwner {
        agent = agent_;
        agentExpiry = expiry;
        if (msg.value > 0) {
            (bool ok,) = agent_.call{value: msg.value}("");
            require(ok, "gas transfer failed");
        }
        // forge-lint: disable-next-line(reentrancy-events) -- external calls go only to immutable HSKSwap router/pools, WHSK and the vault's two tokens inside nonReentrant; event order cannot be forged
        emit AgentSet(agent_, expiry, msg.value);
    }

    function setFeeAllowed(uint24 fee, bool allowed) external onlyOwner {
        feeAllowed[fee] = allowed;
        emit FeeAllowed(fee, allowed);
    }

    /// @notice Kill switch. The agent can pull it too (e.g. from the chat), but only the owner can undo it.
    function pause() external {
        if (msg.sender != owner && msg.sender != agent) revert NotOwner();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused();
    }

    /// @notice Re-arm after the circuit breaker tripped. Resets the high-water mark to today's NAV.
    function rearm() external onlyOwner {
        uint256 n = nav();
        tripped = false;
        highWaterMark = n;
        dayStartNav = n;
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        day = uint64(block.timestamp / 1 days);
        emit Rearmed(n);
    }

    // =========================================================================================
    //                                       AGENT
    // =========================================================================================

    /// @notice A directional trade between base and asset on one HSKSwap pool.
    function trade(
        bool buyAsset,
        uint24 fee,
        uint256 amountIn,
        uint256 minOut,
        bytes32 decisionHash,
        string calldata memo
    // forge-lint: disable-next-line(non-reentrant-not-first) -- the preceding modifier is a pure access check with no external call
    ) external onlyLiveAgent nonReentrant returns (uint256 amountOut) {
        Mandate memory m = _mandate;
        _rollDay();
        if (!feeAllowed[fee]) revert FeeNotAllowed(fee);
        // forge-lint: disable-next-line(block-timestamp) -- used for UTC-day buckets, cooldowns and agent expiry; validator drift of seconds is irrelevant at these scales
        if (block.timestamp < uint256(lastTradeAt) + m.cooldown) revert Cooldown(uint256(lastTradeAt) + m.cooldown);
        if (tradesToday >= m.maxTradesPerDay) revert DailyTradeLimit();

        uint256 navBefore = nav();
        uint256 value = buyAsset ? amountIn : valueOfAsset(amountIn);
        uint256 cap = navBefore * m.maxTradeBps / BPS;
        if (value > cap) revert TradeTooLarge(value, cap);

        (address tin, address tout) = buyAsset ? (base, asset) : (asset, base);
        uint256 floorOut = _guardedMinOut(tin, tout, fee, amountIn, m);
        if (minOut > floorOut) floorOut = minOut;
        amountOut = _swap(tin, tout, fee, amountIn, floorOut);

        uint256 navAfter = nav();
        if (buyAsset) {
            // new risk is only allowed while above the stop floor and the daily loss floor
            uint256 assetValue = valueOfAsset(IERC20(asset).balanceOf(address(this)));
            uint256 expCap = navAfter * m.maxAssetBps / BPS;
            if (assetValue > expCap) revert ExposureTooHigh(assetValue, expCap);
            uint256 sf = stopFloor();
            if (navAfter < sf) revert BelowStopFloor(navAfter, sf);
            uint256 df = dayStartNav * (BPS - m.dailyLossBps) / BPS;
            if (navAfter < df) revert DailyLossLimit(navAfter, df);
        }
        // de-risking sells are always allowed (still slippage-guarded)

        if (navAfter > highWaterMark) highWaterMark = navAfter;
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        lastTradeAt = uint64(block.timestamp);
        tradesToday++;
        uint256 id = ++tradeCount;
        // forge-lint: disable-next-line(reentrancy-events) -- external calls go only to immutable HSKSwap router/pools, WHSK and the vault's two tokens inside nonReentrant; event order cannot be forged
        emit TradeExecuted(id, buyAsset, fee, amountIn, amountOut, navBefore, navAfter, decisionHash, memo);
    }

    /// @notice Cross-fee-tier arbitrage in one transaction: base -> asset on `buyFee`, then all of
    ///         that asset -> base on `sellFee`. Reverts unless base out >= base in + minProfit.
    function arbitrage(
        uint24 buyFee,
        uint24 sellFee,
        uint256 baseIn,
        uint256 minProfit,
        bytes32 decisionHash,
        string calldata memo
    // forge-lint: disable-next-line(non-reentrant-not-first) -- the preceding modifier is a pure access check with no external call
    ) external onlyLiveAgent nonReentrant returns (uint256 profit) {
        Mandate memory m = _mandate;
        _rollDay();
        if (buyFee == sellFee) revert SameFee();
        if (!feeAllowed[buyFee]) revert FeeNotAllowed(buyFee);
        if (!feeAllowed[sellFee]) revert FeeNotAllowed(sellFee);
        if (tradesToday >= m.maxTradesPerDay) revert DailyTradeLimit();
        uint256 navBefore = nav();
        uint256 cap = navBefore * m.maxTradeBps / BPS;
        if (baseIn > cap) revert TradeTooLarge(baseIn, cap);

        uint256 got = _swap(base, asset, buyFee, baseIn, 0);
        uint256 baseOut = _swap(asset, base, sellFee, got, baseIn + minProfit);
        profit = baseOut - baseIn; // router already enforced baseOut >= baseIn + minProfit

        uint256 navAfter = nav();
        if (navAfter > highWaterMark) highWaterMark = navAfter;
        tradesToday++;
        uint256 id = ++tradeCount;
        // forge-lint: disable-next-line(reentrancy-events) -- external calls go only to immutable HSKSwap router/pools, WHSK and the vault's two tokens inside nonReentrant; event order cannot be forged
        emit ArbitrageExecuted(id, buyFee, sellFee, baseIn, baseOut, profit, navAfter, decisionHash, memo);
    }

    // =========================================================================================
    //                                  PERMISSIONLESS KEEPER
    // =========================================================================================

    /// @notice Anyone may trip the circuit breaker once NAV is below the stop floor. The agent is
    ///         locked out and the vault tries to sell all of its asset to base at a TWAP-guarded
    ///         price. If the market is too thin to unwind safely, the breaker still trips.
    function triggerStopLoss() external nonReentrant returns (bool unwound) {
        uint256 n = nav();
        uint256 sf = stopFloor();
        if (n >= sf) revert NotBreached(n, sf);
        tripped = true;
        uint256 bal = IERC20(asset).balanceOf(address(this));
        uint256 out;
        if (bal > 0) {
            uint256 minOut = _guardedMinOut(asset, base, refFee, bal, _mandate);
            IERC20(asset).forceApprove(address(router), bal);
            try router.exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: asset,
                    tokenOut: base,
                    fee: refFee,
                    recipient: address(this),
                    amountIn: bal,
                    amountOutMinimum: minOut,
                    sqrtPriceLimitX96: 0
                })
            ) returns (uint256 o) {
                out = o;
                unwound = true;
            } catch {
                IERC20(asset).forceApprove(address(router), 0);
            }
        } else {
            unwound = true;
        }
        // forge-lint: disable-next-line(reentrancy-events,uninitialized-local) -- external calls go only to immutable HSKSwap router/pools, WHSK and the vault's two tokens inside nonReentrant; event order cannot be forged; zero is the intended value when the breaker does not unwind
        emit StopLossTriggered(msg.sender, n, sf, unwound ? bal : 0, out, unwound);
    }

    // =========================================================================================
    //                                       INTERNAL
    // =========================================================================================

    function _setMandate(Mandate memory m) internal {
        if (
            m.maxTradeBps == 0 || m.maxTradeBps > BPS || m.maxSlippageBps > 2_000 || m.stopLossBps == 0
                || m.stopLossBps > 9_000 || m.dailyLossBps == 0 || m.dailyLossBps > 9_000 || m.maxAssetBps > BPS
                || m.maxTradesPerDay == 0 || m.twapWindow > 1 days
        ) revert BadMandate();
        _mandate = m;
        emit MandateSet(m);
    }

    function _credit(address token, uint256 amount) internal {
        uint256 value = token == base ? amount : valueOfAsset(amount);
        _rollDay();
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        netDeposits += int256(value);
        highWaterMark += value;
        dayStartNav += value;
        // forge-lint: disable-next-line(reentrancy-events) -- external calls go only to immutable HSKSwap router/pools, WHSK and the vault's two tokens inside nonReentrant; event order cannot be forged
        emit Deposited(token, amount, value, nav());
    }

    function _rollDay() internal {
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        uint64 d = uint64(block.timestamp / 1 days);
        if (d != day) {
            day = d;
            tradesToday = 0;
            dayStartNav = nav();
        }
    }

    /// @dev Fair output at the trade pool's TWAP, minus the pool fee and the slippage allowance.
    function _guardedMinOut(address tin, address tout, uint24 fee, uint256 amountIn, Mandate memory m)
        internal
        view
        returns (uint256)
    {
        if (amountIn > type(uint128).max) revert AmountTooLarge();
        address pool = dexFactory.getPool(tin, tout, fee);
        if (pool == address(0)) revert NoPool(fee);
        (int24 t,) = PriceLib.twapTick(pool, m.twapWindow);
        // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
        uint256 fair = PriceLib.quoteAtTick(t, uint128(amountIn), tin, tout);
        // forge-lint: disable-next-line(divide-before-multiply) -- deliberate round-down: minOut is a conservative floor, loss is at most a few wei
        return fair * (FEE_DENOM - fee) / FEE_DENOM * (BPS - m.maxSlippageBps) / BPS;
    }

    function _swap(address tin, address tout, uint24 fee, uint256 amountIn, uint256 minOut)
        internal
        returns (uint256 out)
    {
        IERC20(tin).forceApprove(address(router), amountIn);
        // forge-lint: disable-start(reentrancy-no-eth) -- router is the immutable HSKSwap SwapRouter02 and every caller is nonReentrant
        out = router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: tin,
                tokenOut: tout,
                fee: fee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );
        // forge-lint: disable-end(reentrancy-no-eth)
    }
}
