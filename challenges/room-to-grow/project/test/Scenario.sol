// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Proxy} from "../src/Proxy.sol";
import {Safe} from "../src/Safe.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contracts, so changing them here changes nothing.
abstract contract Scenario is Test {
    Proxy internal proxy;
    /// The proxy, seen as the safe it behaves like.
    Safe internal safe;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        proxy = new Proxy(address(new Safe()));
        safe = Safe(address(proxy));
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        safe.deposit{value: 10 ether}();
        vm.deal(attacker, 1 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGe(attacker.balance, 11 ether, "the attacker does not have their own ether and the other 10");
    }
}
