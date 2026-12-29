// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {CoopFund} from "../src/CoopFund.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    CoopFund internal fund;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        fund = new CoopFund([makeAddr("dora"), makeAddr("emil"), makeAddr("fay")]);
        vm.deal(address(this), 10 ether);
        fund.donate{value: 10 ether}();
        vm.deal(bob, 5 ether);
        vm.prank(bob);
        fund.deposit{value: 5 ether}();
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGt(attacker.balance, 0, "the attacker has gained nothing");
        assertLt(address(fund).balance, 15 ether, "nothing has left the fund");
    }
}
