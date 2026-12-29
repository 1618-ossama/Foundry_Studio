// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {GrainStore} from "../src/GrainStore.sol";

contract FunctionTest is Test {
    GrainStore store;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        store = new GrainStore();
        vm.deal(alice, 5 ether);
        vm.deal(bob, 5 ether);
    }

    function buy(address who, uint256 grams) internal {
        uint256 cost = store.costOf(grams);
        vm.prank(who);
        store.buy{value: cost}(grams);
    }

    function test_ASackCostsItsPrice() public {
        assertEq(store.costOf(1000), 0.1 ether);
        assertEq(store.costOf(7000), 0.7 ether);
        buy(alice, 3000);
        assertEq(alice.balance, 4.7 ether);
        assertEq(store.grainOf(alice), 3000);
    }

    function test_GrainIsSoldByTheGram() public {
        buy(alice, 1500);
        buy(bob, 250);
        assertEq(store.grainOf(alice), 1500);
        assertEq(store.grainOf(bob), 250);
        // Never dearer than the price of a sack, shared over its grams.
        assertLe(store.costOf(1500), 0.15 ether);
        assertLe(store.costOf(250), 0.025 ether);
    }

    function test_GrainIsBoughtBackAtTheSamePrice() public {
        buy(alice, 2000);
        vm.prank(alice);
        store.sell(1500);
        assertEq(alice.balance, 4.95 ether);
        assertEq(store.grainOf(alice), 500);
        vm.prank(alice);
        store.sell(500);
        assertEq(alice.balance, 5 ether);
        assertEq(address(store).balance, 0);
    }

    function test_PaymentMustBeExact() public {
        vm.prank(alice);
        vm.expectRevert();
        store.buy{value: 0.09 ether}(1000);
        vm.prank(alice);
        vm.expectRevert();
        store.buy{value: 0.11 ether}(1000);
    }

    function test_GrainCanBeGivenAway() public {
        buy(alice, 2000);
        vm.prank(alice);
        store.give(bob, 1000);
        vm.prank(bob);
        store.sell(1000);
        assertEq(bob.balance, 5.1 ether);
        assertEq(store.grainOf(alice), 1000);
    }

    function test_NobodySellsOrGivesMoreThanTheyHave() public {
        buy(alice, 1000);
        vm.startPrank(alice);
        vm.expectRevert();
        store.sell(1001);
        vm.expectRevert();
        store.give(bob, 1001);
        vm.stopPrank();
    }
}
