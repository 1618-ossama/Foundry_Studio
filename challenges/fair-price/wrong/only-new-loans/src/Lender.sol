// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";
import {Pool} from "./Pool.sol";

/// @notice Lends USD against GEM, up to half of what the GEM is worth.
contract Lender {
    Token public immutable gem;
    Token public immutable usd;
    Pool public immutable pool;

    mapping(address user => uint256) public collateralOf;
    mapping(address user => uint256) public debtOf;

    error NotEnoughCollateral();

    constructor(Token gem_, Token usd_, Pool pool_) {
        gem = gem_;
        usd = usd_;
        pool = pool_;
    }

    /// @notice The most USD `user` may owe.
    function limitOf(address user) public view returns (uint256) {
        return collateralOf[user] * pool.price() / 1e18 / 2;
    }

    /// The limit for new loans, which an attacker would want to inflate.
    function borrowLimitOf(address user) public view returns (uint256) {
        // The average cannot be moved within one transaction. If the market has just fallen, the
        // lower current price counts.
        uint256 price = pool.price();
        uint256 average = pool.averagePrice();
        if (average < price) price = average;
        uint256 value = collateralOf[user] * price / 1e18;
        return value / 2;
    }

    function deposit(uint256 amount) external {
        collateralOf[msg.sender] += amount;
        require(gem.transferFrom(msg.sender, address(this), amount), "transfer failed");
    }

    /// @notice Takes GEM back, as long as what stays behind still covers your debt.
    function withdraw(uint256 amount) external {
        collateralOf[msg.sender] -= amount;
        if (debtOf[msg.sender] > limitOf(msg.sender)) revert NotEnoughCollateral();
        require(gem.transfer(msg.sender, amount), "transfer failed");
    }

    function borrow(uint256 amount) external {
        debtOf[msg.sender] += amount;
        if (debtOf[msg.sender] > borrowLimitOf(msg.sender)) revert NotEnoughCollateral();
        require(usd.transfer(msg.sender, amount), "transfer failed");
    }

    function repay(uint256 amount) external {
        debtOf[msg.sender] -= amount;
        require(usd.transferFrom(msg.sender, address(this), amount), "transfer failed");
    }
}
