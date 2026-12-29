// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice A market for GEM against USD. The product of the two reserves never falls: whoever
/// buys one side makes it dearer. Traders pay a fee of 0.3%.
contract Pool {
    Token public immutable gem;
    Token public immutable usd;
    address private immutable owner;

    uint256 public reserveGem;
    uint256 public reserveUsd;

    /// @notice How long a new price has to last before the average has reached it.
    uint256 public constant WINDOW = 1 hours;

    // The average as it stood at the last trade.
    uint256 private average;
    uint256 private averagedAt;

    event Trade(address indexed trader, bool boughtGem, uint256 amountIn, uint256 amountOut);

    error TooLittleOut(uint256 amountOut);

    constructor(Token gem_, Token usd_) {
        gem = gem_;
        usd = usd_;
        owner = msg.sender;
    }

    /// @notice Puts in the first reserves, which set the starting price.
    function seed(uint256 gemAmount, uint256 usdAmount) external {
        require(msg.sender == owner && reserveGem == 0, "not allowed");
        reserveGem = gemAmount;
        reserveUsd = usdAmount;
        average = price();
        averagedAt = block.timestamp;
        require(gem.transferFrom(msg.sender, address(this), gemAmount), "transfer failed");
        require(usd.transferFrom(msg.sender, address(this), usdAmount), "transfer failed");
    }

    /// @notice USD for one GEM, with 18 decimals.
    function price() public view returns (uint256) {
        return reserveUsd * 1e18 / reserveGem;
    }

    /// @notice The price averaged over time. A trade does not change it at once: the price it
    /// leaves behind only counts for as long as it stands.
    function averagePrice() public view returns (uint256) {
        uint256 passed = block.timestamp - averagedAt;
        if (passed >= WINDOW) return price();
        return (average * (WINDOW - passed) + price() * passed) / WINDOW;
    }

    /// Records the time the current price has stood, before a trade changes it.
    function _record() private {
        average = averagePrice();
        averagedAt = block.timestamp;
    }

    function buyGem(uint256 usdIn, uint256 minGemOut) external returns (uint256 gemOut) {
        _record();
        gemOut = _out(usdIn, reserveUsd, reserveGem);
        if (gemOut < minGemOut) revert TooLittleOut(gemOut);
        reserveUsd += usdIn;
        reserveGem -= gemOut;
        emit Trade(msg.sender, true, usdIn, gemOut);
        require(usd.transferFrom(msg.sender, address(this), usdIn), "transfer failed");
        require(gem.transfer(msg.sender, gemOut), "transfer failed");
    }

    function sellGem(uint256 gemIn, uint256 minUsdOut) external returns (uint256 usdOut) {
        _record();
        usdOut = _out(gemIn, reserveGem, reserveUsd);
        if (usdOut < minUsdOut) revert TooLittleOut(usdOut);
        reserveGem += gemIn;
        reserveUsd -= usdOut;
        emit Trade(msg.sender, false, gemIn, usdOut);
        require(gem.transferFrom(msg.sender, address(this), gemIn), "transfer failed");
        require(usd.transfer(msg.sender, usdOut), "transfer failed");
    }

    function _out(uint256 amountIn, uint256 reserveIn, uint256 reserveOut) private pure returns (uint256) {
        uint256 afterFee = amountIn * 997;
        return afterFee * reserveOut / (reserveIn * 1000 + afterFee);
    }
}
