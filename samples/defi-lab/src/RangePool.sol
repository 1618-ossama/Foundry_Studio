// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice Concentrated liquidity: each position provides x*y = L^2 liquidity only between two
/// prices. Prices are token1 per token0; the contract works with their square roots, scaled by 1e18.
///   amount0 held = L * (1/sqrtP - 1/sqrtUpper)    amount1 held = L * (sqrtP - sqrtLower)
/// with sqrtP clamped to the range.
/// Simplifications compared with Uniswap v3: at most 16 positions, looped over instead of indexed by
/// ticks; any price can bound a range; positions are not transferable; fees are only paid out when a
/// position is removed.
contract RangePool {
    uint256 internal constant WAD = 1e18;
    uint256 public constant MAX_POSITIONS = 16;

    struct Position {
        address owner;
        uint256 liquidity;
        uint256 sqrtLower;
        uint256 sqrtUpper;
        uint256 fees0;
        uint256 fees1;
    }

    Token public immutable token0;
    Token public immutable token1;
    uint256 public immutable feeBps;
    uint256 public sqrtPrice;
    Position[] internal positions;

    event Mint(address indexed owner, uint256 id, uint256 liquidity, uint256 amount0, uint256 amount1);
    event Burn(address indexed owner, uint256 id, uint256 amount0, uint256 amount1, uint256 fees0, uint256 fees1);
    event Swap(address indexed trader, bool zeroForOne, uint256 amountIn, uint256 amountOut);

    error BadRange();
    error TooManyPositions();
    error NoLiquidity();
    error NotOwner();
    error Slippage(uint256 amountOut, uint256 minOut);

    constructor(Token token0_, Token token1_, uint256 feeBps_, uint256 price_) {
        require(feeBps_ < 10_000 && price_ > 0, "bad parameters");
        token0 = token0_;
        token1 = token1_;
        feeBps = feeBps_;
        sqrtPrice = _sqrt(price_ * WAD);
    }

    function price() external view returns (uint256) {
        return (sqrtPrice * sqrtPrice) / WAD;
    }

    function positionCount() external view returns (uint256) {
        return positions.length;
    }

    function position(uint256 id) external view returns (Position memory) {
        return positions[id];
    }

    /// @notice Tokens a position holds at the current price (without fees).
    function amountsOf(uint256 id) public view returns (uint256 amount0, uint256 amount1) {
        Position storage p = positions[id];
        uint256 s = _clamp(sqrtPrice, p.sqrtLower, p.sqrtUpper);
        amount0 = _amount0(p.liquidity, s, p.sqrtUpper);
        amount1 = (p.liquidity * (s - p.sqrtLower)) / WAD;
    }

    /// @notice Adds the most liquidity between two prices that the two maximum amounts can pay for.
    function addPosition(uint256 priceLower, uint256 priceUpper, uint256 max0, uint256 max1)
        external
        returns (uint256 id, uint256 amount0, uint256 amount1)
    {
        uint256 a = _sqrt(priceLower * WAD);
        uint256 b = _sqrt(priceUpper * WAD);
        if (a == 0 || a >= b) revert BadRange();
        uint256 s = _clamp(sqrtPrice, a, b);
        // Above the range a position is all token1, below it all token0.
        uint256 l0 = s < b ? (((max0 * s) / WAD) * b) / (b - s) : type(uint256).max;
        uint256 l1 = s > a ? (max1 * WAD) / (s - a) : type(uint256).max;
        uint256 liquidity = l0 < l1 ? l0 : l1;
        if (liquidity == 0) revert NoLiquidity();
        // What the depositor pays is rounded up, what the pool pays out is rounded down.
        amount0 = s < b ? _amount0(liquidity, s, b) + 1 : 0;
        amount1 = s > a ? (liquidity * (s - a)) / WAD + 1 : 0;
        if (amount0 > max0) amount0 = max0;
        if (amount1 > max1) amount1 = max1;
        while (id < positions.length && positions[id].liquidity != 0) id++;
        if (id == MAX_POSITIONS) revert TooManyPositions();
        if (id == positions.length) positions.push();
        positions[id] = Position(msg.sender, liquidity, a, b, 0, 0);
        token0.transferFrom(msg.sender, address(this), amount0);
        token1.transferFrom(msg.sender, address(this), amount1);
        emit Mint(msg.sender, id, liquidity, amount0, amount1);
    }

    /// @notice Withdraws a whole position and its fees. The next position added reuses the id.
    function removePosition(uint256 id) external returns (uint256 amount0, uint256 amount1) {
        Position storage p = positions[id];
        if (p.owner != msg.sender) revert NotOwner();
        if (p.liquidity == 0) revert NoLiquidity();
        (amount0, amount1) = amountsOf(id);
        uint256 f0 = p.fees0;
        uint256 f1 = p.fees1;
        p.liquidity = 0;
        p.fees0 = 0;
        p.fees1 = 0;
        token0.transfer(msg.sender, amount0 + f0);
        token1.transfer(msg.sender, amount1 + f1);
        emit Burn(msg.sender, id, amount0, amount1, f0, f1);
    }

    /// @notice Liquidity of the positions that a price moving down (or up) from `s` would trade against.
    function activeLiquidity(uint256 s, bool down) public view returns (uint256 total) {
        for (uint256 i; i < positions.length; i++) {
            if (_active(positions[i], s, down)) total += positions[i].liquidity;
        }
    }

    /// @notice Swaps up to `amountIn`; if the liquidity runs out, only `used` is taken.
    function swap(bool zeroForOne, uint256 amountIn, uint256 minOut) external returns (uint256 out, uint256 used) {
        uint256 s = sqrtPrice;
        uint256 left = amountIn;
        while (left > 0) {
            (uint256 target, bool found) = _nextBoundary(s, zeroForOne);
            if (!found) break;
            uint256 liquidity = activeLiquidity(s, zeroForOne);
            if (liquidity == 0) {
                s = target; // a gap between ranges costs nothing to cross
                continue;
            }
            (uint256 next, uint256 paid, uint256 fee, uint256 got) = _step(zeroForOne, s, target, liquidity, left);
            _payFees(s, zeroForOne, liquidity, fee);
            left -= paid;
            out += got;
            if (next == s) break; // too little left to move the price
            s = next;
        }
        used = amountIn - left;
        if (out == 0) revert NoLiquidity();
        if (out < minOut) revert Slippage(out, minOut);
        sqrtPrice = s;
        (Token tokenIn, Token tokenOut) = zeroForOne ? (token0, token1) : (token1, token0);
        tokenIn.transferFrom(msg.sender, address(this), used);
        tokenOut.transfer(msg.sender, out);
        emit Swap(msg.sender, zeroForOne, used, out);
    }

    /// @dev One stretch of the swap, during which the active liquidity does not change.
    function _step(bool down, uint256 s, uint256 target, uint256 liquidity, uint256 left)
        internal
        view
        returns (uint256 next, uint256 paid, uint256 fee, uint256 got)
    {
        // Input, before the fee, that would take the price exactly to the boundary.
        uint256 full = down ? _amount0(liquidity, target, s) + 1 : (liquidity * (target - s)) / WAD + 1;
        uint256 gross = _divUp(full * 10_000, 10_000 - feeBps);
        if (left >= gross) {
            next = target;
            paid = gross;
            fee = gross - full;
        } else {
            uint256 net = (left * (10_000 - feeBps)) / 10_000;
            // Rounded so that the price moves no further than the input pays for.
            next = down ? _divUp(WAD * liquidity * s, WAD * liquidity + net * s) : s + (net * WAD) / liquidity;
            paid = left;
            fee = left - net;
        }
        got = down ? (liquidity * (s - next)) / WAD : _amount0(liquidity, s, next);
    }

    /// @dev The fee on a stretch goes to the positions that were active in it, pro rata.
    function _payFees(uint256 s, bool down, uint256 liquidity, uint256 fee) internal {
        for (uint256 i; i < positions.length; i++) {
            Position storage p = positions[i];
            if (!_active(p, s, down)) continue;
            if (down) p.fees0 += (fee * p.liquidity) / liquidity;
            else p.fees1 += (fee * p.liquidity) / liquidity;
        }
    }

    function _active(Position storage p, uint256 s, bool down) internal view returns (bool) {
        return down ? p.sqrtLower < s && s <= p.sqrtUpper : p.sqrtLower <= s && s < p.sqrtUpper;
    }

    /// @dev The nearest range end strictly beyond `s` in the direction of travel.
    function _nextBoundary(uint256 s, bool down) internal view returns (uint256 best, bool found) {
        for (uint256 i; i < positions.length; i++) {
            Position storage p = positions[i];
            if (p.liquidity == 0) continue;
            uint256[2] memory ends = [p.sqrtLower, p.sqrtUpper];
            for (uint256 j; j < 2; j++) {
                uint256 e = ends[j];
                if (down ? e < s && (!found || e > best) : e > s && (!found || e < best)) {
                    best = e;
                    found = true;
                }
            }
        }
    }

    /// @dev token0 between two square-root prices, a <= b, rounded down.
    function _amount0(uint256 liquidity, uint256 a, uint256 b) internal pure returns (uint256) {
        return (((liquidity * WAD) / a) * (b - a)) / b;
    }

    function _clamp(uint256 x, uint256 a, uint256 b) internal pure returns (uint256) {
        return x < a ? a : x > b ? b : x;
    }

    function _divUp(uint256 a, uint256 b) internal pure returns (uint256) {
        return (a + b - 1) / b;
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
