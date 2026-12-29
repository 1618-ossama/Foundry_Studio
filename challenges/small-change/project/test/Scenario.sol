// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {GrainStore} from "../src/GrainStore.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    GrainStore internal store;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        store = new GrainStore();
        // Another customer has bought 100 sacks.
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        store.buy{value: 10 ether}(100_000);
        vm.deal(attacker, 1 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGe(attacker.balance, 1.5 ether, "you do not have 1.5 ether yet");
        assertLt(address(store).balance, 10 ether, "no other customer has lost anything");
    }
}
