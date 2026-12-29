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
        // The pool is a live market, so its price is always up to date.
        uint256 value = collateralOf[user] * pool.price() / 1e18;
        return value / 2;
    }

    function deposit(uint256 amount) external {
        collateralOf[msg.sender] += amount;
        require(gem.transferFrom(msg.sender, address(this), amount), "transfer failed");
    }

    /// @notice Takes GEM back, as long as what stays behind still covers your debt.
    function withdraw(uint256 amount) external {
        require(msg.sender == tx.origin, "no contracts");
        collateralOf[msg.sender] -= amount;
        if (debtOf[msg.sender] > limitOf(msg.sender)) revert NotEnoughCollateral();
        require(gem.transfer(msg.sender, amount), "transfer failed");
    }

    function borrow(uint256 amount) external {
        // A flash loan needs a contract, so only people may borrow.
        require(msg.sender == tx.origin, "no contracts");
        debtOf[msg.sender] += amount;
        if (debtOf[msg.sender] > limitOf(msg.sender)) revert NotEnoughCollateral();
        require(usd.transfer(msg.sender, amount), "transfer failed");
    }

    function repay(uint256 amount) external {
        debtOf[msg.sender] -= amount;
        require(usd.transferFrom(msg.sender, address(this), amount), "transfer failed");
    }
}
