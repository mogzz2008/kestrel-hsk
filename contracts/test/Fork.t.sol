// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {KestrelFactory} from "../src/KestrelFactory.sol";
import {KestrelVault} from "../src/KestrelVault.sol";
import {Mandate, Market} from "../src/KestrelTypes.sol";

/// @notice Runs against the real HSKSwap deployments. Skipped unless the fork RPC env var is set:
///         HSK_TESTNET_RPC=https://testnet.hsk.xyz HSK_MAINNET_RPC=https://mainnet.hsk.xyz forge test --mc Fork
abstract contract ForkBase is Test {
    KestrelFactory factory;
    KestrelVault vault;
    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    bool live;

    function _boot(string memory rpcVar, Market memory m, uint24[] memory fees) internal {
        string memory rpc = vm.envOr(rpcVar, string(""));
        if (bytes(rpc).length == 0) return;
        // <RPC var>_BLOCK pins the fork (CI pins testnet to a block where its two fee tiers are still mispriced;
        // anyone arbitraging them on the live testnet would otherwise make the arb test depend on the day)
        uint256 pin = vm.envOr(string.concat(rpcVar, "_BLOCK"), uint256(0));
        if (pin > 0) vm.createSelectFork(rpc, pin);
        else vm.createSelectFork(rpc);
        live = true;
        factory = new KestrelFactory(m);
        Mandate memory dm = factory.defaultMandate();
        dm.cooldown = 0;
        dm.maxSlippageBps = 300;
        vm.deal(owner, 1_000 ether);
        vm.prank(owner);
        vault = KestrelVault(payable(factory.createVault(agent, uint64(block.timestamp + 1 days), dm, fees)));
    }
}

contract ForkTestnet is ForkBase {
    address constant ROUTER = 0xa6914E66690c6794244B5f66a09eAEbf66254237;
    address constant FACTORY = 0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0;
    address constant USDT = 0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F;
    address constant WHSK = 0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6;

    function setUp() public {
        uint24[] memory fees = new uint24[](2);
        fees[0] = 500;
        fees[1] = 3000;
        _boot("HSK_TESTNET_RPC", Market(ROUTER, FACTORY, USDT, WHSK, 500), fees);
        if (!live) return;
        deal(USDT, owner, 100 ether);
        vm.startPrank(owner);
        IERC20(USDT).approve(address(vault), type(uint256).max);
        vault.deposit(USDT, 100 ether);
        vault.depositNative{value: 0.5 ether}();
        vm.stopPrank();
    }

    function test_RealPoolsValuationAndTrade() public {
        if (!live) return;
        uint256 n = vault.nav();
        assertGt(n, 100 ether);
        vm.prank(agent);
        uint256 out = vault.trade(true, 500, 5 ether, 0, keccak256("fork"), "fork buy");
        assertGt(out, 0);
        vm.prank(agent);
        vault.trade(false, 500, out / 2, 0, keccak256("fork"), "fork sell");
    }

    function test_RealAtomicArbitrageBetweenFeeTiers() public {
        if (!live) return;
        // whichever direction is profitable on the live testnet pools
        vm.startPrank(agent);
        try vault.arbitrage(3000, 500, 1 ether, 1, keccak256("arb"), "fork arb") returns (uint256 p) {
            assertGt(p, 0);
        } catch {
            uint256 p2 = vault.arbitrage(500, 3000, 1 ether, 1, keccak256("arb"), "fork arb");
            assertGt(p2, 0);
        }
        vm.stopPrank();
    }

    function test_RealCircuitBreakerNotBreached() public {
        if (!live) return;
        vm.expectRevert();
        vault.triggerStopLoss();
    }
}

contract ForkMainnet is ForkBase {
    address constant ROUTER = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    address constant FACTORY = 0x972cA9D1662F5e029cD18327D29026532E84c742;
    address constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;

    function setUp() public {
        uint24[] memory fees = new uint24[](1);
        fees[0] = 3000;
        _boot("HSK_MAINNET_RPC", Market(ROUTER, FACTORY, USDT, WHSK, 3000), fees);
        if (!live) return;
        vm.prank(owner);
        vault.depositNative{value: 200 ether}();
    }

    function test_MainnetValuationIn6DecimalUsdt() public {
        if (!live) return;
        uint256 n = vault.nav(); // USDT has 6 decimals on mainnet
        emit log_named_decimal_uint("NAV of 200 HSK in USDT", n, 6);
        assertGt(n, 1e6); // > $1
        assertLt(n, 1_000e6); // < $1000
    }

    function test_MainnetGuardedSellThroughRealRouter() public {
        if (!live) return;
        vm.prank(agent);
        uint256 out = vault.trade(false, 3000, 20 ether, 0, keccak256("mainnet-fork"), "fork sell");
        emit log_named_decimal_uint("USDT out for 20 HSK", out, 6);
        assertGt(out, 0);
        assertGt(IERC20(USDT).balanceOf(address(vault)), 0);
    }
}

interface IRouter {
    struct P { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }
    function exactInputSingle(P calldata p) external payable returns (uint256);
}

/// @notice Crash drill on a fork of HSK testnet: a whale dumps WHSK into the reference pool,
///         the vault's TWAP NAV falls through the floor, and a random keeper trips the breaker.
contract ForkCrashDrill is ForkBase {
    address constant ROUTER = 0xa6914E66690c6794244B5f66a09eAEbf66254237;
    address constant FACTORY = 0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0;
    address constant USDT = 0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F;
    address constant WHSK = 0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6;

    function setUp() public {
        uint24[] memory fees = new uint24[](2);
        fees[0] = 500;
        fees[1] = 3000;
        _boot("HSK_TESTNET_RPC", Market(ROUTER, FACTORY, USDT, WHSK, 500), fees);
        if (!live) return;
        Mandate memory m = factory.defaultMandate();
        m.cooldown = 0;
        m.maxSlippageBps = 2_000;
        m.stopLossBps = 300; // 3% drawdown breaker
        m.maxTradeBps = 10_000;
        m.maxAssetBps = 10_000;
        vm.prank(owner);
        vault.setMandate(m);
        vm.prank(owner);
        vault.depositNative{value: 0.5 ether}(); // all-in HSK: fully exposed
    }

    function test_CrashDrill_KeeperTripsBreakerOnRealPools() public {
        if (!live) return;
        uint256 navBefore = vault.nav();
        uint256 floor = vault.stopFloor();
        emit log_named_decimal_uint("NAV before (USDT)", navBefore, 18);
        emit log_named_decimal_uint("stop floor (USDT)", floor, 18);

        // whale dumps WHSK into the 0.05% reference pool
        address whale = makeAddr("whale");
        deal(WHSK, whale, 12 ether);
        vm.startPrank(whale);
        IERC20(WHSK).approve(ROUTER, type(uint256).max);
        IRouter(ROUTER).exactInputSingle(IRouter.P(WHSK, USDT, 500, whale, 12 ether, 0, 0));
        vm.stopPrank();

        // let the TWAP catch up with the new price
        vm.warp(block.timestamp + 900);
        vm.roll(block.number + 450);
        uint256 navAfter = vault.nav();
        emit log_named_decimal_uint("NAV after dump (USDT)", navAfter, 18);
        assertLt(navAfter, floor, "dump must breach the floor");

        // the agent can no longer add risk
        vm.prank(agent);
        vm.expectRevert();
        vault.trade(true, 500, 1 ether, 0, 0, "");

        // any keeper trips it
        address keeper = makeAddr("keeper");
        vm.prank(keeper);
        bool unwound = vault.triggerStopLoss();
        emit log_named_uint("unwound (1=yes)", unwound ? 1 : 0);
        assertTrue(vault.tripped());
        vm.prank(agent);
        vm.expectRevert(KestrelVault.IsTripped.selector);
        vault.arbitrage(3000, 500, 1, 0, 0, "");
        // owner can still withdraw everything
        vm.startPrank(owner);
        vault.withdraw(WHSK, IERC20(WHSK).balanceOf(address(vault)), owner);
        vault.withdraw(USDT, IERC20(USDT).balanceOf(address(vault)), owner);
        vm.stopPrank();
        assertEq(vault.nav(), 0);
    }
}
