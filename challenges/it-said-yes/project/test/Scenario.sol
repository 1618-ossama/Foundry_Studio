// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "../src/IERC20.sol";
import {Token} from "../src/Token.sol";
import {SavingsBox} from "../src/SavingsBox.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contracts, so changing them here changes nothing.
abstract contract Scenario is Test {
    IERC20 internal token;
    SavingsBox internal box;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        Token t = new Token();
        token = t;
        box = new SavingsBox(t);
        t.mint(bob, 1000 ether);
        vm.startPrank(bob);
        t.approve(address(box), 1000 ether);
        box.save(1000 ether);
        vm.stopPrank();
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGt(token.balanceOf(attacker), 0, "the attacker holds no tokens");
        assertLt(token.balanceOf(address(box)), 1000 ether, "nothing has left the box");
    }
}
