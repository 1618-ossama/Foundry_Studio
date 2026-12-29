// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {Vault} from "../src/Vault.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contracts, so changing them here changes nothing.
abstract contract Scenario is Test {
    VaultFactory internal factory;
    address internal attacker = makeAddr("attacker");
    /// Has been paid 5 ether into a vault not yet created.
    address internal bob = makeAddr("bob");
    /// Has created a vault, been paid 3 ether into it, and not yet initialised it.
    address internal carol = makeAddr("carol");

    function setUp() public {
        factory = new VaultFactory();
        vm.deal(factory.vaultOf(bob), 5 ether);
        vm.prank(carol);
        factory.create(carol);
        vm.deal(factory.vaultOf(carol), 3 ether);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGt(attacker.balance, 0, "the attacker has gained nothing");
        assertLt(
            factory.vaultOf(bob).balance + factory.vaultOf(carol).balance, 8 ether, "nobody has lost anything"
        );
    }
}
