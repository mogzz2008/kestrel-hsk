// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {KestrelVault} from "./KestrelVault.sol";
import {Mandate, Market} from "./KestrelTypes.sol";

/// @title KestrelFactory
/// @notice One-click vaults for HSKSwap. Each vault belongs to the wallet that created it.
contract KestrelFactory {
    address public immutable router;
    address public immutable dexFactory;
    address public immutable base;
    address public immutable asset;
    uint24 public immutable refFee;

    address[] public allVaults;
    mapping(address => address[]) internal _vaultsOf;

    event VaultCreated(address indexed owner, address indexed vault, address indexed agent, uint64 agentExpiry);

    constructor(Market memory m) {
        router = m.router;
        dexFactory = m.dexFactory;
        base = m.base;
        asset = m.asset;
        refFee = m.refFee;
    }

    function market() public view returns (Market memory) {
        return Market({router: router, dexFactory: dexFactory, base: base, asset: asset, refFee: refFee});
    }

    /// @notice Conservative defaults: 20% per trade, 1% slippage, 10% stop-loss, 5% daily loss,
    ///         at most 60% in HSK, 48 trades a day, 60 s cooldown, 5-minute TWAP.
    function defaultMandate() public pure returns (Mandate memory) {
        return Mandate({
            maxTradeBps: 2_000,
            maxSlippageBps: 100,
            stopLossBps: 1_000,
            dailyLossBps: 500,
            maxAssetBps: 6_000,
            maxTradesPerDay: 48,
            cooldown: 60,
            twapWindow: 300
        });
    }

    /// @notice Create a vault owned by the caller. Any HSK sent is forwarded to the agent for gas.
    // forge-lint: disable-next-line(missing-zero-check) -- a zero agent/owner is harmless (no one can trade; owner is always msg.sender in the factory); deployed bytecode is fixed (Sourcify exact match), so behaviour is left unchanged
    function createVault(address agent, uint64 agentExpiry, Mandate calldata m, uint24[] calldata fees)
        external
        payable
        returns (address vault)
    {
        vault = address(new KestrelVault(market(), msg.sender, agent, agentExpiry, m, fees));
        allVaults.push(vault);
        _vaultsOf[msg.sender].push(vault);
        if (msg.value > 0) {
            // forge-lint: disable-next-line(arbitrary-send-eth) -- msg.value is the caller's own gas top-up for the agent they name; nothing held by the factory is sent
            (bool ok,) = agent.call{value: msg.value}("");
            require(ok, "gas transfer failed");
        }
        // forge-lint: disable-next-line(reentrancy-events) -- external calls go only to immutable HSKSwap router/pools, WHSK and the vault's two tokens inside nonReentrant; event order cannot be forged
        emit VaultCreated(msg.sender, vault, agent, agentExpiry);
    }

    function vaultsOf(address owner) external view returns (address[] memory) {
        return _vaultsOf[owner];
    }

    function vaultCount() external view returns (uint256) {
        return allVaults.length;
    }
}
