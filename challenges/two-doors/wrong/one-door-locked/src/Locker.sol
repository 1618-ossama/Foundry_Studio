// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Keeps ether for its users.
contract Locker {
    mapping(address user => uint256) public balanceOf;
    bool private locked;

    error Locked();
    error NothingToWithdraw();
    error SendFailed();

    modifier nonReentrant() {
        if (locked) revert Locked();
        locked = true;
        _;
        locked = false;
    }

    function deposit() external payable {
        balanceOf[msg.sender] += msg.value;
    }

    /// @notice Hands part of your balance to another user.
    function give(address to, uint256 amount) external {
        // Nobody may give everything away during a withdrawal.
        if (locked && amount == balanceOf[msg.sender]) revert Locked();
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    /// @notice Sends you everything you have here.
    function withdraw() external nonReentrant {
        uint256 amount = balanceOf[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert SendFailed();
        balanceOf[msg.sender] = 0;
    }
}
