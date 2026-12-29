// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice Constant-product pool (x * y = k) with a configurable fee.
contract Amm {
    Token public immutable token0;
    Token public immutable token1;
    uint256 public immutable feeBps;
    uint256 public reserve0;
    uint256 public reserve1;
    uint256 public totalShares;
    mapping(address provider => uint256) public sharesOf;

    event Swap(address indexed trader, bool zeroForOne, uint256 amountIn, uint256 amountOut);
    event LiquidityAdded(address indexed provider, uint256 amount0, uint256 amount1, uint256 shares);
    event LiquidityRemoved(address indexed provider, uint256 amount0, uint256 amount1, uint256 shares);

    error Slippage(uint256 amountOut, uint256 minOut);
    error ZeroShares();

    constructor(Token token0_, Token token1_, uint256 feeBps_) {
        require(feeBps_ < 10_000, "fee too high");
        token0 = token0_;
        token1 = token1_;
        feeBps = feeBps_;
    }

    function quote(bool zeroForOne, uint256 amountIn) public view returns (uint256) {
        (uint256 rIn, uint256 rOut) = zeroForOne ? (reserve0, reserve1) : (reserve1, reserve0);
        uint256 net = amountIn * (10_000 - feeBps);
        return (net * rOut) / (rIn * 10_000 + net);
    }

    /// @return token1 per token0, scaled by 1e18.
    function spotPrice() external view returns (uint256) {
        return (reserve1 * 1e18) / reserve0;
    }

    function swap(bool zeroForOne, uint256 amountIn, uint256 minOut) external returns (uint256 out) {
        out = quote(zeroForOne, amountIn);
        if (out < minOut) revert Slippage(out, minOut);
        if (zeroForOne) {
            reserve0 += amountIn;
            reserve1 -= out;
            token0.transferFrom(msg.sender, address(this), amountIn);
            token1.transfer(msg.sender, out);
        } else {
            reserve1 += amountIn;
            reserve0 -= out;
            token1.transferFrom(msg.sender, address(this), amountIn);
            token0.transfer(msg.sender, out);
        }
        emit Swap(msg.sender, zeroForOne, amountIn, out);
    }

    function addLiquidity(uint256 amount0, uint256 amount1) external returns (uint256 shares) {
        if (totalShares == 0) {
            shares = _sqrt(amount0 * amount1);
        } else {
            uint256 s0 = (amount0 * totalShares) / reserve0;
            uint256 s1 = (amount1 * totalShares) / reserve1;
            shares = s0 < s1 ? s0 : s1;
        }
        if (shares == 0) revert ZeroShares();
        sharesOf[msg.sender] += shares;
        totalShares += shares;
        reserve0 += amount0;
        reserve1 += amount1;
        token0.transferFrom(msg.sender, address(this), amount0);
        token1.transferFrom(msg.sender, address(this), amount1);
        emit LiquidityAdded(msg.sender, amount0, amount1, shares);
    }

    function removeLiquidity(uint256 shares) external returns (uint256 amount0, uint256 amount1) {
        amount0 = (shares * reserve0) / totalShares;
        amount1 = (shares * reserve1) / totalShares;
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        reserve0 -= amount0;
        reserve1 -= amount1;
        token0.transfer(msg.sender, amount0);
        token1.transfer(msg.sender, amount1);
        emit LiquidityRemoved(msg.sender, amount0, amount1, shares);
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }
}
