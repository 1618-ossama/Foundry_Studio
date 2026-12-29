// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Shows how Solidity assigns variables to 32-byte slots.
contract Layout {
    uint128 public a = 1; // slot 0, bytes 0-15
    uint64 public b = 2; // slot 0, bytes 16-23
    bool public flag = true; // slot 0, byte 24
    uint256 public big = 0xBEEF; // slot 1
    address public owner = msg.sender; // slot 2
    mapping(address account => uint256) public balances; // slot 3 (values at keccak(key . 3))
    uint256[] public list; // slot 4 holds the length, items start at keccak(4)
    string public note = "short"; // slot 5, inline below 32 bytes

    function setBalance(address account, uint256 value) external {
        balances[account] = value;
    }

    function push(uint256 value) external {
        list.push(value);
    }

    function setNote(string calldata value) external {
        note = value;
    }

    function setPacked(uint128 a_, uint64 b_, bool flag_) external {
        (a, b, flag) = (a_, b_, flag_);
    }
}
