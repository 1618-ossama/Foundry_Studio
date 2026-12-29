// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Pool} from "../src/Pool.sol";
import {Lender} from "../src/Lender.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contracts, so changing them here changes nothing.
abstract contract Scenario is Test {
    Pool internal pool;
    Lender internal lender;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        pool = new Pool();
        lender = new Lender(pool);
        vm.deal(address(this), 20 ether);
        lender.fund{value: 20 ether}();
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        pool.deposit{value: 10 ether}();
        vm.deal(attacker, 30 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGe(attacker.balance, 31 ether, "the attacker does not have 31 ether");
        assertLt(address(lender).balance, 20 ether, "the lender has lost nothing");
    }
}
