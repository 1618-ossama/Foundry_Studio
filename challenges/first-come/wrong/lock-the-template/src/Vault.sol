// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice One person's vault. Deployed once, then used by every clone through `delegatecall`,
/// so a constructor cannot set it up: `initialize` does.
contract Vault {
    address public owner;

    event Initialized(address indexed owner);
    event Received(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);

    error AlreadyInitialized();
    error NotOwner();
    error NoOwner();
    error SendFailed();

    /// Nobody may take over the shared copy.
    constructor() {
        owner = address(0xdead);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice Sets the owner, once.
    function initialize(address owner_) external {
        if (owner != address(0)) revert AlreadyInitialized();
        if (owner_ == address(0)) revert NoOwner();
        owner = owner_;
        emit Initialized(owner_);
    }

    /// @notice Sends some of the vault's ether to its owner.
    function withdraw(uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        emit Withdrawn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}
