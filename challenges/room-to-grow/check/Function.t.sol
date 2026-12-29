// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Proxy} from "../src/Proxy.sol";
import {Safe} from "../src/Safe.sol";

/// A later version of the logic, which only adds to it.
contract NextSafe is Safe {
    function version() external pure returns (uint256) {
        return 2;
    }
}

contract FunctionTest is Test {
    Proxy proxy;
    Safe safe;
    address logic;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        logic = address(new Safe());
        proxy = new Proxy(logic);
        safe = Safe(address(proxy));
        vm.deal(alice, 5 ether);
        vm.deal(bob, 5 ether);
    }

    function test_TheProxyKnowsItsLogicAndAdmin() public view {
        assertEq(proxy.implementation(), logic);
        assertEq(proxy.admin(), address(this));
        assertEq(safe.depositCount(), 0);
    }

    function test_DepositAndWithdraw() public {
        vm.startPrank(alice);
        safe.deposit{value: 3 ether}();
        assertEq(safe.balanceOf(alice), 3 ether);
        assertEq(address(proxy).balance, 3 ether);
        safe.withdraw(1 ether);
        safe.withdraw(2 ether);
        vm.expectRevert();
        safe.withdraw(1);
        vm.stopPrank();
        assertEq(alice.balance, 5 ether);
    }

    function test_DepositForSomebodyElse() public {
        vm.prank(alice);
        safe.depositFor{value: 2 ether}(bob);
        assertEq(safe.balanceOf(bob), 2 ether);
        assertEq(safe.balanceOf(alice), 0);
        vm.prank(bob);
        safe.withdraw(2 ether);
        assertEq(bob.balance, 7 ether);
    }

    function test_TheFrontPageShowsWhoWasCreditedLast() public {
        vm.prank(alice);
        safe.deposit{value: 1 ether}();
        assertEq(safe.lastDepositor(), alice);
        vm.prank(alice);
        safe.depositFor{value: 1 ether}(bob);
        assertEq(safe.lastDepositor(), bob);
        assertEq(safe.depositCount(), 2);
    }

    function test_AnUpgradeKeepsEverybodysSavings() public {
        vm.prank(alice);
        safe.deposit{value: 2 ether}();
        vm.prank(bob);
        safe.deposit{value: 1 ether}();
        // The admin is the last to be credited, with nothing.
        safe.depositFor(address(this));

        address next = address(new NextSafe());
        proxy.upgradeTo(next);
        assertEq(proxy.implementation(), next);
        assertEq(proxy.admin(), address(this));
        assertEq(NextSafe(address(proxy)).version(), 2);
        assertEq(safe.balanceOf(alice), 2 ether);
        assertEq(safe.depositCount(), 3);
        assertEq(safe.lastDepositor(), address(this));
        vm.prank(alice);
        safe.withdraw(2 ether);
        assertEq(alice.balance, 5 ether);
    }

    function test_NobodyElseUpgrades() public {
        address next = address(new NextSafe());
        vm.prank(alice);
        vm.expectRevert();
        proxy.upgradeTo(next);
    }
}
