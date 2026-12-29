// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice Two-coin stable-swap pool (Curve's invariant):
///   4A(x + y) + D = 4AD + D^3 / (4xy)
/// A large A keeps the price near 1:1 while the pool is roughly balanced; A = 0 would be x*y = k.
/// Simplifications: both tokens have 18 decimals and should be worth the same, A never changes, and
/// liquidity is added and removed only in the pool's own proportion (so no imbalance fee is needed).
contract StableSwap {
    Token public immutable token0;
    Token public immutable token1;
    uint256 public immutable amplification;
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
    error NotConverged();

    constructor(Token token0_, Token token1_, uint256 amplification_, uint256 feeBps_) {
        require(amplification_ > 0 && amplification_ <= 1e6 && feeBps_ < 10_000, "bad parameters");
        token0 = token0_;
        token1 = token1_;
        amplification = amplification_;
        feeBps = feeBps_;
    }

    /// @notice D: what the two reserves would add up to if the pool were balanced. Newton's method.
    function invariantD(uint256 x, uint256 y) public view returns (uint256 d) {
        uint256 sum = x + y;
        if (sum == 0) return 0;
        uint256 ann = 4 * amplification;
        d = sum;
        for (uint256 i; i < 255; i++) {
            uint256 dp = (((d * d) / (2 * x)) * d) / (2 * y); // D^3 / (4xy)
            uint256 previous = d;
            d = ((ann * sum + 2 * dp) * d) / ((ann - 1) * d + 3 * dp);
            if (d > previous ? d - previous <= 1 : previous - d <= 1) return d;
        }
        revert NotConverged();
    }

    /// @dev The other reserve that keeps D, given one of them. Newton's method on the invariant.
    function _other(uint256 x, uint256 d) internal view returns (uint256 y) {
        uint256 ann = 4 * amplification;
        uint256 c = (((d * d) / (2 * x)) * d) / (2 * ann);
        uint256 b = x + d / ann;
        y = d;
        for (uint256 i; i < 255; i++) {
            uint256 previous = y;
            y = (y * y + c) / (2 * y + b - d);
            if (y > previous ? y - previous <= 1 : previous - y <= 1) return y;
        }
        revert NotConverged();
    }

    function quote(bool zeroForOne, uint256 amountIn) public view returns (uint256) {
        (uint256 rIn, uint256 rOut) = zeroForOne ? (reserve0, reserve1) : (reserve1, reserve0);
        if (amountIn == 0 || rIn == 0) return 0;
        uint256 y = _other(rIn + amountIn, invariantD(rIn, rOut));
        // One wei less, so that rounding in the iteration never favours the trader.
        uint256 out = rOut > y + 1 ? rOut - y - 1 : 0;
        return out - (out * feeBps) / 10_000;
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

    /// @notice The first deposit sets the proportion; later ones take `amount0` and the matching token1.
    function addLiquidity(uint256 amount0, uint256 amount1) external returns (uint256 shares) {
        if (totalShares == 0) {
            shares = invariantD(amount0, amount1);
        } else {
            shares = (amount0 * totalShares) / reserve0;
            amount1 = (amount0 * reserve1 + reserve0 - 1) / reserve0;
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
}
