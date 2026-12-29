// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "./IERC20.sol";

interface IAllowance {
    function allowance(address who, address spender) external view returns (uint256);
}

/// @notice Keeps tokens for its savers.
contract SavingsBox {
    IERC20 public immutable token;
    mapping(address saver => uint256) public savedBy;
    uint256 public totalSaved;

    event Saved(address indexed saver, address indexed payer, uint256 amount);
    event TakenOut(address indexed saver, uint256 amount);

    constructor(IERC20 token_) {
        token = token_;
    }

    /// @notice Saves tokens for yourself. Approve the box first.
    function save(uint256 amount) external {
        _mustBeAbleToPay(amount);
        token.transferFrom(msg.sender, address(this), amount);
        _record(msg.sender, amount);
    }

    /// @notice Saves your tokens in somebody else's name, as a present.
    function saveFor(address saver, uint256 amount) external {
        _mustBeAbleToPay(amount);
        token.transferFrom(msg.sender, address(this), amount);
        _record(saver, amount);
    }

    /// @notice Takes some of your savings out again.
    function takeOut(uint256 amount) external {
        savedBy[msg.sender] -= amount;
        totalSaved -= amount;
        emit TakenOut(msg.sender, amount);
        require(token.transfer(msg.sender, amount), "transfer failed");
    }

    function _mustBeAbleToPay(uint256 amount) private view {
        require(token.balanceOf(msg.sender) >= amount, "not enough tokens");
        require(IAllowance(address(token)).allowance(msg.sender, address(this)) >= amount, "approve first");
    }

    function _record(address saver, uint256 amount) private {
        savedBy[saver] += amount;
        totalSaved += amount;
        emit Saved(saver, msg.sender, amount);
    }
}
