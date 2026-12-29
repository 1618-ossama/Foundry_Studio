// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {LuckyNumber} from "../src/LuckyNumber.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    LuckyNumber internal game;
    address internal attacker = makeAddr("attacker");

    function setUp() public {
        vm.roll(1000);
        game = new LuckyNumber{value: 35 ether}();
        vm.deal(attacker, 1 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGe(attacker.balance, 36 ether, "the attacker does not yet have their ether and the house's 35");
    }
}
