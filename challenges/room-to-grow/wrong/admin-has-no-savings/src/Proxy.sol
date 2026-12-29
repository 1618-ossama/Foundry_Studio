// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Holds the state and runs the logic of `implementation` on it. The admin can replace the logic.
contract Proxy {
    address public implementation;
    address public admin;

    event Upgraded(address indexed implementation);

    constructor(address implementation_) {
        implementation = implementation_;
        admin = msg.sender;
    }

    function upgradeTo(address next) external {
        require(msg.sender == admin, "not the admin");
        // The admin looks after the safe and has no business saving in it.
        (bool ok, bytes memory data) = implementation.delegatecall(abi.encodeWithSignature("balanceOf(address)", msg.sender));
        require(ok && abi.decode(data, (uint256)) == 0, "savers cannot be admin");
        require(next.code.length > 0, "no code there");
        implementation = next;
        emit Upgraded(next);
    }

    /// Everything else goes to the logic.
    fallback() external payable {
        address logic = implementation;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), logic, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
