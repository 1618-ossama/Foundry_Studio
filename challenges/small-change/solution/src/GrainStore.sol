// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Sells grain for ether, and buys it back at the same price.
contract GrainStore {
    uint256 public constant GRAMS_PER_SACK = 1000;
    uint256 public constant SACK_PRICE = 0.1 ether;

    mapping(address customer => uint256 grams) public grainOf;

    event Bought(address indexed customer, uint256 grams, uint256 cost);
    event Sold(address indexed customer, uint256 grams, uint256 value);

    error WrongPayment(uint256 expected);
    error PaymentFailed();

    /// @notice What `grams` of grain cost to buy.
    function costOf(uint256 grams) public pure returns (uint256) {
        // The price is per sack. Multiply first, so that no grams are dropped.
        return grams * SACK_PRICE / GRAMS_PER_SACK;
    }

    /// @notice What the store pays for `grams` of grain.
    function valueOf(uint256 grams) public pure returns (uint256) {
        return grams * SACK_PRICE / GRAMS_PER_SACK;
    }

    /// @notice Buys grain. Send exactly `costOf(grams)`.
    function buy(uint256 grams) external payable {
        uint256 cost = costOf(grams);
        if (msg.value != cost) revert WrongPayment(cost);
        grainOf[msg.sender] += grams;
        emit Bought(msg.sender, grams, cost);
    }

    /// @notice Sells grain back to the store.
    function sell(uint256 grams) external {
        uint256 value = valueOf(grams);
        grainOf[msg.sender] -= grams;
        emit Sold(msg.sender, grams, value);
        (bool ok,) = msg.sender.call{value: value}("");
        if (!ok) revert PaymentFailed();
    }

    /// @notice Hands some of your grain to another customer.
    function give(address to, uint256 grams) external {
        grainOf[msg.sender] -= grams;
        grainOf[to] += grams;
    }
}
