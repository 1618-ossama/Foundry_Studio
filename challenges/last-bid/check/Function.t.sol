// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Auction} from "../src/Auction.sol";

contract FunctionTest is Test {
    Auction auction;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        auction = new Auction();
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
    }

    function bid(address who, uint256 amount) internal {
        vm.prank(who);
        auction.bid{value: amount}();
    }

    /// Takes whatever the contract holds for `who`, if it has not been sent already.
    function collect(address who) internal {
        if (auction.owed(who) != 0) {
            vm.prank(who);
            auction.withdraw();
        }
    }

    function test_TheHighestBidLeads() public {
        bid(alice, 1 ether);
        bid(bob, 2 ether);
        assertEq(auction.highestBidder(), bob);
        assertEq(auction.highestBid(), 2 ether);
    }

    function test_ABidMustBeHigher() public {
        bid(alice, 1 ether);
        vm.prank(bob);
        vm.expectRevert();
        auction.bid{value: 1 ether}();
        vm.prank(bob);
        vm.expectRevert();
        auction.bid();
    }

    function test_TheOutbidGetEverythingBack() public {
        bid(alice, 1 ether);
        bid(bob, 2 ether);
        bid(alice, 3 ether);
        bid(bob, 4 ether);
        collect(alice);
        collect(bob);
        assertEq(alice.balance, 10 ether);
        assertEq(bob.balance, 6 ether);
        assertEq(address(auction).balance, 4 ether);
    }

    function test_AWalletContractCanTakePartAndIsRepaid() public {
        Wallet wallet = new Wallet();
        vm.deal(address(wallet), 1 ether);
        bid(address(wallet), 1 ether);
        bid(bob, 2 ether);
        collect(address(wallet));
        assertEq(address(wallet).balance, 1 ether);
    }

    /// A wallet that is closed for a while must not lose its money.
    function test_NobodyLosesARefund() public {
        Wallet wallet = new Wallet();
        vm.deal(address(wallet), 1 ether);
        bid(address(wallet), 1 ether);
        wallet.setClosed(true);
        vm.prank(bob);
        try auction.bid{value: 2 ether}() {}
        catch {
            return;
        }
        wallet.setClosed(false);
        collect(address(wallet));
        assertEq(address(wallet).balance, 1 ether);
    }

    function test_TheSellerIsPaidOnceAtTheEnd() public {
        bid(alice, 1 ether);
        vm.expectRevert();
        auction.settle();
        vm.warp(block.timestamp + 3 days);
        vm.prank(bob);
        vm.expectRevert();
        auction.bid{value: 2 ether}();

        auction.settle();
        vm.expectRevert();
        auction.settle();

        uint256 before = address(this).balance;
        auction.withdraw();
        assertEq(address(this).balance - before, 1 ether);
        vm.expectRevert();
        auction.withdraw();
    }

    function test_OnlyWhatIsOwedIsPaid() public {
        bid(alice, 1 ether);
        vm.prank(bob);
        vm.expectRevert();
        auction.withdraw();
    }

    receive() external payable {}
}

/// Writes down what it receives, like many wallet contracts.
contract Wallet {
    bool closed;
    uint256 public received;
    uint256 public payments;

    function setClosed(bool closed_) external {
        closed = closed_;
    }

    receive() external payable {
        require(!closed, "closed");
        received += msg.value;
        payments++;
    }
}
