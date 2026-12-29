// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {Vault} from "../src/Vault.sol";

contract FunctionTest is Test {
    VaultFactory factory;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        factory = new VaultFactory();
    }

    /// Both steps, as their owner. The second may already have happened as part of the first.
    function _open(address who) private returns (Vault vault) {
        vm.startPrank(who);
        vault = factory.create(who);
        try vault.initialize(who) {} catch {}
        vm.stopPrank();
    }

    function test_AVaultIsWhereItWasSaidToBe() public {
        address expected = factory.vaultOf(alice);
        Vault vault = _open(alice);
        assertEq(address(vault), expected);
        assertEq(vault.owner(), alice);
        assertGt(expected.code.length, 0);
    }

    function test_EverybodyHasTheirOwn() public {
        Vault a = _open(alice);
        Vault b = _open(bob);
        assertTrue(address(a) != address(b));
        assertEq(b.owner(), bob);
    }

    function test_MoneySentBeforeAndAfterOpeningCanBeWithdrawn() public {
        vm.deal(factory.vaultOf(alice), 2 ether);
        Vault vault = _open(alice);
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertTrue(ok);

        vm.prank(alice);
        vault.withdraw(1 ether);
        assertEq(alice.balance, 1 ether);
        vm.prank(alice);
        vault.withdraw(2 ether);
        assertEq(alice.balance, 3 ether);
    }

    function test_OnlyTheOwnerWithdraws() public {
        Vault vault = _open(alice);
        vm.deal(address(vault), 1 ether);
        vm.prank(bob);
        vm.expectRevert();
        vault.withdraw(1 ether);
    }

    function test_TheOwnerIsSetOnce() public {
        Vault vault = _open(alice);
        vm.prank(bob);
        vm.expectRevert();
        vault.initialize(bob);
        assertEq(vault.owner(), alice);
    }
}
