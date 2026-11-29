// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {IUniswapV3Pool} from "../interfaces/IHSKSwap.sol";

/// @title PriceLib
/// @notice Time-weighted prices from HSKSwap pools (port of Uniswap's OracleLibrary for 0.8).
library PriceLib {
    error ZeroWindow();

    /// @notice Arithmetic-mean tick over `window` seconds. Falls back to the spot tick when
    ///         `window` is 0 or the pool has no observation history that old.
    function twapTick(address pool, uint32 window) internal view returns (int24 tick, bool isTwap) {
        if (window != 0) {
            uint32[] memory ago = new uint32[](2);
            ago[0] = window;
            ago[1] = 0;
            try IUniswapV3Pool(pool).observe(ago) returns (int56[] memory cum, uint160[] memory) {
                int56 delta = cum[1] - cum[0];
                int56 w = int56(uint56(window));
                // forge-lint: disable-next-line(unsafe-typecast) -- value range is bounded (timestamps/1 days fit uint64; token amounts < 2^128; NAV < 2^255; TWAP tick within int24)
                tick = int24(delta / w);
                if (delta < 0 && (delta % w != 0)) tick--;
                return (tick, true);
            } catch {}
        }
        // forge-lint: disable-next-line(unused-return) -- only the tick from slot0 is needed
        (, tick,,,,,) = IUniswapV3Pool(pool).slot0();
        return (tick, false);
    }

    /// @notice Amount of `quoteToken` that `baseAmount` of `baseToken` is worth at `tick`.
    function quoteAtTick(int24 tick, uint128 baseAmount, address baseToken, address quoteToken)
        internal
        pure
        returns (uint256 quoteAmount)
    {
        uint160 sqrtRatioX96 = TickMath.getSqrtPriceAtTick(tick);
        if (sqrtRatioX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtRatioX96) * sqrtRatioX96;
            quoteAmount = baseToken < quoteToken
                ? FullMath.mulDiv(ratioX192, baseAmount, 1 << 192)
                : FullMath.mulDiv(1 << 192, baseAmount, ratioX192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtRatioX96, sqrtRatioX96, 1 << 64);
            quoteAmount = baseToken < quoteToken
                ? FullMath.mulDiv(ratioX128, baseAmount, 1 << 128)
                : FullMath.mulDiv(1 << 128, baseAmount, ratioX128);
        }
    }
}
