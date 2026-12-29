// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Logic {
    uint256 public number;
    address public lastCaller;

    function setNumber(uint256 n) external {
        number = n;
        lastCaller = msg.sender;
    }
}

/// @notice Same storage layout as Logic: delegatecall runs Logic's code on *this* storage.
contract Proxy {
    uint256 public number;
    address public lastCaller;

    function viaCall(Logic logic, uint256 n) external {
        logic.setNumber(n);
    }

    function viaDelegatecall(address logic, uint256 n) external {
        (bool ok,) = logic.delegatecall(abi.encodeCall(Logic.setNumber, (n)));
        require(ok, "delegatecall failed");
    }
}
