// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Locker} from "../src/Locker.sol";

contract FunctionTest is Test {
    Locker locker;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        locker = new Locker();
        vm.deal(alice, 5 ether);
        vm.prank(alice);
        locker.deposit{value: 5 ether}();
    }

    function test_DepositIsRecorded() public view {
        assertEq(locker.balanceOf(alice), 5 ether);
    }

    function test_WithdrawPaysEverythingOnce() public {
        vm.prank(alice);
        locker.withdraw();
        assertEq(alice.balance, 5 ether);
        assertEq(locker.balanceOf(alice), 0);
        vm.prank(alice);
        vm.expectRevert();
        locker.withdraw();
    }

    function test_AGiftCanBeWithdrawn() public {
        vm.prank(alice);
        locker.give(bob, 2 ether);
        vm.prank(bob);
        locker.withdraw();
        assertEq(bob.balance, 2 ether);
        assertEq(locker.balanceOf(alice), 3 ether);
    }

    function test_NobodyGivesMoreThanTheyHave() public {
        vm.prank(alice);
        vm.expectRevert();
        locker.give(bob, 6 ether);
    }

    function test_SeveralCanWithdrawInTurn() public {
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        locker.deposit{value: 1 ether}();
        vm.prank(alice);
        locker.withdraw();
        vm.prank(bob);
        locker.withdraw();
        assertEq(address(locker).balance, 0);
    }
}
