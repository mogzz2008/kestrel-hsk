// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ISwapRouter02} from "../../src/interfaces/IHSKSwap.sol";
import {PriceLib} from "../../src/libraries/PriceLib.sol";

contract MockERC20 is ERC20 {
    uint8 internal immutable _dec;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amt) external {
        _mint(to, amt);
    }

    function burnFrom(address from, uint256 amt) external {
        _burn(from, amt);
    }
}

contract MockWHSK is MockERC20 {
    constructor() MockERC20("Wrapped HSK", "WHSK", 18) {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }
}

/// @dev A pool whose spot tick and TWAP tick can be set independently.
contract MockPool {
    address public token0;
    address public token1;
    uint24 public fee;
    int24 public spotTick;
    int24 public twapTick;
    bool public observeBroken;

    constructor(address a, address b, uint24 f) {
        (token0, token1) = a < b ? (a, b) : (b, a);
        fee = f;
    }

    function setTicks(int24 spot, int24 twap) external {
        spotTick = spot;
        twapTick = twap;
    }

    function setObserveBroken(bool b) external {
        observeBroken = b;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (0, spotTick, 0, 1, 1, 0, true);
    }

    function observe(uint32[] calldata ago) external view returns (int56[] memory c, uint160[] memory s) {
        require(!observeBroken, "OLD");
        c = new int56[](ago.length);
        s = new uint160[](ago.length);
        for (uint256 i; i < ago.length; ++i) {
            // cumulative(t) = twapTick * t  ->  mean over [now-ago, now] == twapTick
            c[i] = int56(twapTick) * int56(int256(1_000_000 - uint256(ago[i])));
        }
    }
}

contract MockDexFactory {
    mapping(bytes32 => address) public pools;

    function setPool(address a, address b, uint24 fee, address pool) external {
        pools[_k(a, b, fee)] = pool;
        pools[_k(b, a, fee)] = pool;
    }

    function getPool(address a, address b, uint24 fee) external view returns (address) {
        return pools[_k(a, b, fee)];
    }

    function _k(address a, address b, uint24 fee) internal pure returns (bytes32) {
        return keccak256(abi.encode(a, b, fee));
    }
}

/// @dev Swaps at the pool's SPOT tick minus the pool fee, minting the output token.
contract MockRouter {
    MockDexFactory public immutable f;

    constructor(MockDexFactory f_) {
        f = f_;
    }

    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        MockPool pool = MockPool(f.getPool(p.tokenIn, p.tokenOut, p.fee));
        require(address(pool) != address(0), "no pool");
        MockERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        out = PriceLib.quoteAtTick(pool.spotTick(), uint128(p.amountIn), p.tokenIn, p.tokenOut);
        out = out * (1_000_000 - p.fee) / 1_000_000;
        require(out >= p.amountOutMinimum, "Too little received");
        MockERC20(p.tokenOut).mint(p.recipient, out);
    }
}
