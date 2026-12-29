// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Sells one thing to the highest bidder.
contract Auction {
    address public immutable seller;
    uint256 public immutable endsAt;

    address public highestBidder;
    uint256 public highestBid;
    bool public settled;

    /// @notice What the contract still has to pay out, per address.
    mapping(address account => uint256) public owed;

    event Bid(address indexed bidder, uint256 amount);
    event Settled(address winner, uint256 amount);

    error Closed();
    error NotDue();
    error TooLow();
    error NothingOwed();
    error SendFailed();

    constructor() {
        seller = msg.sender;
        endsAt = block.timestamp + 3 days;
    }

    /// @notice Bids what you send. The bidder you outbid is repaid at once.
    function bid() external payable {
        if (block.timestamp >= endsAt) revert Closed();
        if (msg.value <= highestBid) revert TooLow();
        if (msg.sender.code.length != 0) revert Closed();

        address previous = highestBidder;
        uint256 amount = highestBid;
        highestBidder = msg.sender;
        highestBid = msg.value;
        emit Bid(msg.sender, msg.value);

        if (previous != address(0)) {
            (bool ok,) = previous.call{value: amount}("");
            if (!ok) revert SendFailed();
        }
    }

    /// @notice Once the auction is over, books the winning bid to the seller.
    function settle() external {
        if (block.timestamp < endsAt || settled) revert NotDue();
        settled = true;
        owed[seller] += highestBid;
        emit Settled(highestBidder, highestBid);
    }

    /// @notice Sends you what the contract owes you.
    function withdraw() external {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}
