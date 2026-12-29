// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Auction} from "../src/Auction.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    Auction internal auction;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        auction = new Auction();
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        auction.bid{value: 1 ether}();
        vm.deal(attacker, 2 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        uint256 opened = block.timestamp;
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();

        // Later, with the auction still open, Carol offers far more than the leading bid.
        vm.warp(opened + 1 days);
        address carol = makeAddr("carol");
        uint256 offer = auction.highestBid() * 2 + 1 ether;
        vm.deal(carol, offer);
        vm.prank(carol);
        // An ordinary amount of gas goes with it.
        try auction.bid{value: offer, gas: 500_000}() {
            fail("Carol could still bid");
        } catch {}
    }
}
