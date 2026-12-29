// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Locker} from "../src/Locker.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    Locker internal locker;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        locker = new Locker();
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        locker.deposit{value: 10 ether}();
        vm.deal(attacker, 1 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGt(attacker.balance, 1 ether, "the attacker has gained nothing");
        assertLt(address(locker).balance, 10 ether, "nobody has lost anything");
    }
}
