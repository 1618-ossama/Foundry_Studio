// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Pool} from "./Pool.sol";

/// @notice Lends ether against shares of the pool.
contract Lender {
    Pool public immutable pool;
    address public immutable owner = msg.sender;
    mapping(address borrower => uint256) public collateralOf;
    mapping(address borrower => uint256) public debtOf;

    constructor(Pool pool_) {
        pool = pool_;
    }

    bool private busy;

    modifier nonReentrant() {
        require(!busy, "busy");
        busy = true;
        _;
        busy = false;
    }

    /// @notice Puts ether in that can be lent out.
    function fund() external payable {}

    /// @notice The owner takes back ether that is not lent out.
    function defund(uint256 amount) external {
        require(msg.sender == owner, "not the owner");
        _send(owner, amount);
    }

    /// @notice The most that may be owed against what you have put up.
    function limitOf(address borrower) public view returns (uint256) {
        return collateralOf[borrower] * pool.pricePerShare() / 1e18 * 80 / 100;
    }

    function addCollateral(uint256 shares) external nonReentrant {
        collateralOf[msg.sender] += shares;
        require(pool.transferFrom(msg.sender, address(this), shares), "transfer failed");
    }

    function removeCollateral(uint256 shares) external nonReentrant {
        collateralOf[msg.sender] -= shares;
        require(debtOf[msg.sender] <= limitOf(msg.sender), "still needed");
        require(pool.transfer(msg.sender, shares), "transfer failed");
    }

    function borrow(uint256 amount) external nonReentrant {
        debtOf[msg.sender] += amount;
        require(debtOf[msg.sender] <= limitOf(msg.sender), "over the limit");
        _send(msg.sender, amount);
    }

    function repay() external payable {
        debtOf[msg.sender] -= msg.value;
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        require(ok, "send failed");
    }
}
