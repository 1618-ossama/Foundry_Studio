// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice The logic of the safe. Used through `Proxy`, which keeps the ether and the records.
contract Safe {
    mapping(address owner => uint256) public balanceOf;
    /// @notice Who was credited last, shown on the front page.
    address public lastDepositor;
    uint256 public depositCount;

    event Deposited(address indexed owner, address indexed payer, uint256 amount);
    event Withdrawn(address indexed owner, uint256 amount);

    function deposit() external payable {
        _credit(msg.sender);
    }

    /// @notice Puts ether in the safe in somebody else's name.
    function depositFor(address owner) external payable {
        _credit(owner);
    }

    function withdraw(uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        emit Withdrawn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "send failed");
    }

    function _credit(address owner) private {
        require(msg.value > 0, "nothing to deposit");
        balanceOf[owner] += msg.value;
        lastDepositor = owner;
        depositCount += 1;
        emit Deposited(owner, msg.sender, msg.value);
    }
}
