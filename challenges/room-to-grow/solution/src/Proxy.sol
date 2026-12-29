// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Holds the state and runs the logic of `implementation` on it. The admin can replace the logic.
contract Proxy {
    // Where ERC-1967 puts them: far from any slot the logic's own variables can take.
    bytes32 private constant IMPLEMENTATION = bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1);
    bytes32 private constant ADMIN = bytes32(uint256(keccak256("eip1967.proxy.admin")) - 1);

    event Upgraded(address indexed implementation);

    constructor(address implementation_) {
        _write(IMPLEMENTATION, implementation_);
        _write(ADMIN, msg.sender);
    }

    function implementation() public view returns (address) {
        return _read(IMPLEMENTATION);
    }

    function admin() public view returns (address) {
        return _read(ADMIN);
    }

    function upgradeTo(address next) external {
        require(msg.sender == admin(), "not the admin");
        require(next.code.length > 0, "no code there");
        _write(IMPLEMENTATION, next);
        emit Upgraded(next);
    }

    function _read(bytes32 slot) private view returns (address value) {
        assembly {
            value := sload(slot)
        }
    }

    function _write(bytes32 slot, address value) private {
        assembly {
            sstore(slot, value)
        }
    }

    /// Everything else goes to the logic.
    fallback() external payable {
        address logic = implementation();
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
