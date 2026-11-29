// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The risk mandate a vault owner gives the agent. Every field is enforced on-chain.
struct Mandate {
    uint16 maxTradeBps; // max value of one trade, in bps of NAV
    uint16 maxSlippageBps; // max shortfall vs the pool's TWAP (after the pool fee)
    uint16 stopLossBps; // max drawdown from the high-water mark before the circuit breaker trips
    uint16 dailyLossBps; // max loss vs NAV at the start of the UTC day (gates new buys)
    uint16 maxAssetBps; // max share of NAV held in the volatile asset
    uint16 maxTradesPerDay; // directional trades + arbitrage per UTC day
    uint32 cooldown; // seconds between directional trades
    uint32 twapWindow; // seconds of TWAP used for valuation and slippage
}

/// @notice Fixed market wiring shared by every vault a factory creates.
struct Market {
    address router; // HSKSwap SwapRouter02
    address dexFactory; // HSKSwap V3 factory
    address base; // stablecoin the vault is valued in (USDT)
    address asset; // volatile asset (WHSK, wrapped native HSK)
    uint24 refFee; // fee tier of the pool used for NAV valuation
}
