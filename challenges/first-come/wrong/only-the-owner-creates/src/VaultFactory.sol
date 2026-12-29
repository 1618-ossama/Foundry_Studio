// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Vault} from "./Vault.sol";

/// @notice Makes the vaults: minimal clones (EIP-1167) of one `Vault`, at addresses that follow
/// from their owners' addresses.
contract VaultFactory {
    /// The code every vault runs.
    address public immutable implementation;

    event Created(address indexed owner, address vault);

    error CreateFailed();
    error NotYours();

    constructor() {
        implementation = address(new Vault());
    }

    /// @notice Where the vault of `owner` is, or will be.
    function vaultOf(address owner) public view returns (address) {
        bytes32 h = keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(owner), keccak256(_code())));
        return address(uint160(uint256(h)));
    }

    /// @notice Deploys the vault of `owner`. Follow it with `initialize(owner)` on the vault.
    function create(address owner) external returns (Vault vault) {
        if (msg.sender != owner) revert NotYours();
        bytes memory code = _code();
        bytes32 salt = _salt(owner);
        address at;
        assembly {
            at := create2(0, add(code, 32), mload(code), salt)
        }
        if (at == address(0)) revert CreateFailed();
        vault = Vault(payable(at));
        emit Created(owner, at);
    }

    function _salt(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }

    /// Creation code of a clone that passes every call on to `implementation`.
    function _code() private view returns (bytes memory) {
        return abi.encodePacked(
            hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", implementation, hex"5af43d82803e903d91602b57fd5bf3"
        );
    }
}
