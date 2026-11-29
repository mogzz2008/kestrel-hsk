// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {KestrelFactory} from "../src/KestrelFactory.sol";
import {KestrelVault} from "../src/KestrelVault.sol";
import {Mandate, Market} from "../src/KestrelTypes.sol";
import {PriceLib} from "../src/libraries/PriceLib.sol";
import {MockERC20, MockWHSK, MockPool, MockDexFactory, MockRouter} from "./mocks/Mocks.sol";

contract KestrelVaultTest is Test {
    MockERC20 usdt;
    MockWHSK whsk;
    MockDexFactory dex;
    MockRouter router;
    MockPool pool500;
    MockPool pool3000;
    KestrelFactory factory;
    KestrelVault vault;

    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address stranger = makeAddr("stranger");

    int24 constant PRICE_2 = 6932; // 1 asset = ~2 base (both 18 decimals)

    function setUp() public {
        vm.warp(1_800_000_000);
        usdt = new MockERC20("Tether USD", "USDT", 18);
        whsk = new MockWHSK();
        dex = new MockDexFactory();
        router = new MockRouter(dex);
        pool500 = new MockPool(address(usdt), address(whsk), 500);
        pool3000 = new MockPool(address(usdt), address(whsk), 3000);
        dex.setPool(address(usdt), address(whsk), 500, address(pool500));
        dex.setPool(address(usdt), address(whsk), 3000, address(pool3000));
        _price(pool500, PRICE_2, PRICE_2);
        _price(pool3000, PRICE_2, PRICE_2);

        factory = new KestrelFactory(
            Market({router: address(router), dexFactory: address(dex), base: address(usdt), asset: address(whsk), refFee: 500})
        );
        uint24[] memory fees = new uint24[](2);
        fees[0] = 500;
        fees[1] = 3000;
        vm.deal(owner, 10 ether);
        Mandate memory dm = factory.defaultMandate();
        vm.prank(owner);
        vault = KestrelVault(payable(factory.createVault{value: 1 ether}(agent, uint64(block.timestamp + 7 days), dm, fees)));

        usdt.mint(owner, 1_000 ether);
        vm.startPrank(owner);
        usdt.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdt), 1_000 ether);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    /// @dev ticks expressed as "asset priced in base"; flipped when asset is token1.
    function _price(MockPool p, int24 spot, int24 twap) internal {
        if (address(whsk) < address(usdt)) p.setTicks(spot, twap);
        else p.setTicks(-spot, -twap);
    }

    function _buy(uint24 fee, uint256 amt) internal returns (uint256) {
        vm.prank(agent);
        return vault.trade(true, fee, amt, 0, keccak256("d"), "buy");
    }

    function _sell(uint24 fee, uint256 amt) internal returns (uint256) {
        vm.prank(agent);
        return vault.trade(false, fee, amt, 0, keccak256("d"), "sell");
    }

    // ---------------------------------------------------------------- setup / roles

    function test_CreateVaultWiring() public view {
        assertEq(vault.owner(), owner);
        assertEq(vault.agent(), agent);
        assertEq(vault.factory(), address(factory));
        assertEq(vault.refPool(), address(pool500));
        assertTrue(vault.feeAllowed(500));
        assertTrue(vault.feeAllowed(3000));
        assertFalse(vault.feeAllowed(10000));
        assertEq(agent.balance, 1 ether, "gas forwarded to agent");
        assertEq(factory.vaultsOf(owner)[0], address(vault));
        assertEq(factory.vaultCount(), 1);
    }

    function test_DepositUpdatesNavAndHwm() public view {
        assertEq(vault.nav(), 1_000 ether);
        assertEq(vault.highWaterMark(), 1_000 ether);
        assertEq(vault.netDeposits(), int256(1_000 ether));
        assertEq(vault.stopFloor(), 900 ether);
    }

    function test_DepositNativeWrapsAndValuesAtTwap() public {
        vm.prank(owner);
        vault.depositNative{value: 2 ether}();
        assertEq(whsk.balanceOf(address(vault)), 2 ether);
        assertApproxEqRel(vault.nav(), 1_004 ether, 1e14);
    }

    function test_OnlyOwnerCanDepositOrWithdraw() public {
        vm.expectRevert(KestrelVault.NotOwner.selector);
        vm.prank(stranger);
        vault.withdraw(address(usdt), 1, stranger);
        vm.expectRevert(KestrelVault.NotOwner.selector);
        vm.prank(agent);
        vault.withdraw(address(usdt), 1, agent);
    }

    function test_WithdrawLowersHwmAndNetDeposits() public {
        vm.prank(owner);
        vault.withdraw(address(usdt), 400 ether, owner);
        assertEq(usdt.balanceOf(owner), 400 ether);
        assertEq(vault.highWaterMark(), 600 ether);
        assertEq(vault.netDeposits(), int256(600 ether));
    }

    function test_RejectsUnknownToken() public {
        vm.expectRevert(KestrelVault.BadToken.selector);
        vm.prank(owner);
        vault.deposit(address(0xBEEF), 1);
    }

    // ---------------------------------------------------------------- trading

    function test_AgentBuyWithinMandate() public {
        uint256 out = _buy(500, 100 ether);
        assertApproxEqRel(out, 49.975 ether, 1e14); // 100 / 2 minus 0.05% fee
        assertEq(vault.tradeCount(), 1);
        assertEq(vault.tradesToday(), 1);
        assertEq(vault.lastTradeAt(), block.timestamp);
    }

    function test_TradeEmitsDecisionHash() public {
        vm.expectEmit(true, false, false, false, address(vault));
        emit KestrelVault.TradeExecuted(1, true, 500, 0, 0, 0, 0, bytes32(0), "");
        _buy(500, 10 ether);
    }

    function test_StrangerCannotTrade() public {
        vm.expectRevert(KestrelVault.NotAgent.selector);
        vm.prank(stranger);
        vault.trade(true, 500, 1 ether, 0, 0, "");
    }

    function test_ExpiredAgentCannotTrade() public {
        vm.warp(block.timestamp + 8 days);
        vm.expectRevert(KestrelVault.AgentExpired.selector);
        vm.prank(agent);
        vault.trade(true, 500, 1 ether, 0, 0, "");
    }

    function test_TradeTooLargeReverts() public {
        vm.expectRevert(abi.encodeWithSelector(KestrelVault.TradeTooLarge.selector, 201 ether, 200 ether));
        _buy(500, 201 ether);
    }

    function test_FeeTierWhitelist() public {
        vm.expectRevert(abi.encodeWithSelector(KestrelVault.FeeNotAllowed.selector, uint24(10000)));
        _buy(10000, 1 ether);
    }

    function test_CooldownBetweenDirectionalTrades() public {
        _buy(500, 10 ether);
        vm.expectRevert(abi.encodeWithSelector(KestrelVault.Cooldown.selector, block.timestamp + 60));
        _buy(500, 10 ether);
        vm.warp(block.timestamp + 60);
        _buy(500, 10 ether);
    }

    function test_DailyTradeLimitAndRollover() public {
        Mandate memory m = factory.defaultMandate();
        m.maxTradesPerDay = 2;
        m.cooldown = 0;
        vm.prank(owner);
        vault.setMandate(m);
        _buy(500, 1 ether);
        _buy(500, 1 ether);
        vm.expectRevert(KestrelVault.DailyTradeLimit.selector);
        _buy(500, 1 ether);
        vm.warp(block.timestamp + 1 days);
        _buy(500, 1 ether);
        assertEq(vault.tradesToday(), 1);
    }

    function test_SlippageGuardBlocksManipulatedPool() public {
        // spot pushed 5% against us while the TWAP is unchanged: a sandwich
        _price(pool500, PRICE_2 + 500, PRICE_2);
        vm.expectRevert(bytes("Too little received"));
        _buy(500, 100 ether);
    }

    function test_AgentMinOutIsRespectedWhenStricter() public {
        vm.expectRevert(bytes("Too little received"));
        vm.prank(agent);
        vault.trade(true, 500, 100 ether, 60 ether, 0, "");
    }

    function test_ExposureCap() public {
        Mandate memory m = factory.defaultMandate();
        m.maxAssetBps = 1_500;
        m.cooldown = 0;
        vm.prank(owner);
        vault.setMandate(m);
        _buy(500, 140 ether);
        vm.expectRevert();
        _buy(500, 20 ether);
    }

    // ---------------------------------------------------------------- pause / kill switch

    function test_AgentCanPauseButNotUnpause() public {
        vm.prank(agent);
        vault.pause();
        vm.expectRevert(KestrelVault.IsPaused.selector);
        _buy(500, 1 ether);
        vm.expectRevert(KestrelVault.NotOwner.selector);
        vm.prank(agent);
        vault.unpause();
        vm.prank(owner);
        vault.unpause();
        _buy(500, 1 ether);
    }

    function test_StrangerCannotPause() public {
        vm.expectRevert(KestrelVault.NotOwner.selector);
        vm.prank(stranger);
        vault.pause();
    }

    function test_OwnerRotatesAgentWithGas() public {
        address agent2 = makeAddr("agent2");
        vm.prank(owner);
        vault.setAgent{value: 0.5 ether}(agent2, uint64(block.timestamp + 1 days));
        assertEq(agent2.balance, 0.5 ether);
        vm.expectRevert(KestrelVault.NotAgent.selector);
        _buy(500, 1 ether);
    }

    // ---------------------------------------------------------------- stop-loss / circuit breaker

    function _crash() internal {
        // buy 200 of asset, then the asset falls ~60%: NAV 1000 -> ~880 (< 900 floor)
        _buy(500, 200 ether);
        _price(pool500, PRICE_2 - 9163, PRICE_2 - 9163); // 2 -> 0.8
        _price(pool3000, PRICE_2 - 9163, PRICE_2 - 9163);
    }

    function test_BuysBlockedBelowStopFloor() public {
        _crash();
        vm.warp(block.timestamp + 60);
        uint256 floor = vault.stopFloor();
        assertLt(vault.nav(), floor);
        vm.expectRevert();
        _buy(500, 10 ether);
    }

    function test_DeRiskingSellAllowedBelowFloor() public {
        _crash();
        vm.warp(block.timestamp + 60);
        uint256 bal = whsk.balanceOf(address(vault));
        _sell(500, bal / 10);
    }

    function test_AnyoneCanTripAndUnwind() public {
        _crash();
        vm.prank(stranger);
        bool unwound = vault.triggerStopLoss();
        assertTrue(unwound);
        assertTrue(vault.tripped());
        assertEq(whsk.balanceOf(address(vault)), 0);
        vm.expectRevert(KestrelVault.IsTripped.selector);
        _buy(500, 1 ether);
    }

    function test_TripStillLocksAgentWhenUnwindFails() public {
        _crash();
        // spot crashes further than the TWAP: unwinding at TWAP-guarded price is impossible
        _price(pool500, PRICE_2 - 12000, PRICE_2 - 9163);
        bool unwound = vault.triggerStopLoss();
        assertFalse(unwound);
        assertTrue(vault.tripped());
        assertGt(whsk.balanceOf(address(vault)), 0);
    }

    function test_CannotTripWhenHealthy() public {
        vm.expectRevert(abi.encodeWithSelector(KestrelVault.NotBreached.selector, 1_000 ether, 900 ether));
        vault.triggerStopLoss();
    }

    function test_OwnerRearm() public {
        _crash();
        vault.triggerStopLoss();
        vm.prank(owner);
        vault.rearm();
        assertFalse(vault.tripped());
        assertEq(vault.highWaterMark(), vault.nav());
        vm.warp(block.timestamp + 60);
        _buy(500, 1 ether);
    }

    function test_DailyLossLimitBlocksBuys() public {
        Mandate memory m = factory.defaultMandate();
        m.dailyLossBps = 100; // 1%
        m.stopLossBps = 5_000;
        m.cooldown = 0;
        vm.prank(owner);
        vault.setMandate(m);
        _buy(500, 100 ether);
        _price(pool500, PRICE_2 - 1000, PRICE_2 - 1000); // ~10% drop on the 50 asset -> ~ -0.95%..
        _price(pool500, PRICE_2 - 2500, PRICE_2 - 2500); // ~22% drop -> ~ -2.2% NAV
        vm.expectRevert();
        _buy(500, 10 ether);
    }

    // ---------------------------------------------------------------- arbitrage

    function test_AtomicArbitrageProfit() public {
        // asset is cheap on the 0.30% pool (1.6) and rich on the 0.05% pool (2.0)
        _price(pool3000, PRICE_2 - 2231, PRICE_2 - 2231);
        uint256 navBefore = vault.nav();
        vm.prank(agent);
        uint256 profit = vault.arbitrage(3000, 500, 100 ether, 1 ether, keccak256("arb"), "arb 0.30%->0.05%");
        assertGt(profit, 20 ether);
        assertEq(whsk.balanceOf(address(vault)), 0, "no inventory left behind");
        assertEq(vault.nav(), navBefore + profit);
        assertEq(vault.highWaterMark(), navBefore + profit);
    }

    function test_UnprofitableArbitrageReverts() public {
        vm.expectRevert(bytes("Too little received"));
        vm.prank(agent);
        vault.arbitrage(3000, 500, 100 ether, 0, 0, "");
    }

    function test_ArbitrageSizeCapAndSameFee() public {
        vm.startPrank(agent);
        vm.expectRevert(KestrelVault.SameFee.selector);
        vault.arbitrage(500, 500, 1 ether, 0, 0, "");
        vm.expectRevert(abi.encodeWithSelector(KestrelVault.TradeTooLarge.selector, 300 ether, 200 ether));
        vault.arbitrage(3000, 500, 300 ether, 0, 0, "");
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- mandate validation / oracle

    function test_BadMandateRejected() public {
        Mandate memory m = factory.defaultMandate();
        m.stopLossBps = 0;
        vm.expectRevert(KestrelVault.BadMandate.selector);
        vm.prank(owner);
        vault.setMandate(m);
        m = factory.defaultMandate();
        m.maxTradeBps = 10_001;
        vm.expectRevert(KestrelVault.BadMandate.selector);
        vm.prank(owner);
        vault.setMandate(m);
    }

    function test_OnlyOwnerSetsMandate() public {
        Mandate memory m = factory.defaultMandate();
        vm.expectRevert(KestrelVault.NotOwner.selector);
        vm.prank(agent);
        vault.setMandate(m);
    }

    function test_FallsBackToSpotWhenNoObservations() public {
        vm.prank(owner);
        vault.depositNative{value: 1 ether}();
        pool500.setObserveBroken(true);
        assertApproxEqRel(vault.nav(), 1_002 ether, 1e14);
        KestrelVault.Snapshot memory s = vault.snapshot();
        assertFalse(s.twapLive);
    }

    function test_SnapshotConsistent() public {
        _buy(500, 100 ether);
        KestrelVault.Snapshot memory s = vault.snapshot();
        assertEq(s.nav, s.baseBalance + s.assetValue);
        assertEq(s.pnl, int256(s.nav) - s.netDeposits);
        assertEq(s.tradeCount, 1);
        assertTrue(s.twapLive);
        assertEq(s.mandate.maxTradeBps, 2_000);
    }

    function test_QuoteAtTickIdentityAndDecimals() public pure {
        address a = address(1);
        address b = address(2);
        assertEq(PriceLib.quoteAtTick(0, 1e18, a, b), 1e18);
        // 1.0001^-276324 ~= 1e-12: 1 token (18 dp) ~= 1 token (6 dp)
        uint256 q = PriceLib.quoteAtTick(-276324, 1e18, a, b);
        assertApproxEqRel(q, 1e6, 1e15);
    }

    // ---------------------------------------------------------------- fuzz

    /// forge-config: default.fuzz.runs = 512
    function testFuzz_BuysNeverExceedCapOrFloor(uint256 amt, int24 move) public {
        amt = bound(amt, 1 ether, 400 ether);
        move = int24(bound(move, -3000, 3000));
        _price(pool500, PRICE_2 + move, PRICE_2 + move);
        uint256 navBefore = vault.nav();
        vm.prank(agent);
        try vault.trade(true, 500, amt, 0, 0, "") {
            assertLe(amt, navBefore * 2_000 / 10_000);
            assertGe(vault.nav(), vault.stopFloor());
        } catch {}
    }

    function testFuzz_StrangersCanNeverMoveFunds(address who, uint256 amt) public {
        vm.assume(who != owner && who != agent);
        vm.startPrank(who);
        vm.expectRevert();
        vault.withdraw(address(usdt), amt, who);
        vm.expectRevert();
        vault.trade(true, 500, amt, 0, 0, "");
        vm.expectRevert();
        vault.arbitrage(3000, 500, amt, 0, 0, "");
        vm.stopPrank();
    }
}
