// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Pool} from "../src/Pool.sol";
import {Lender} from "../src/Lender.sol";

contract FunctionTest is Test {
    Pool pool;
    Lender lender;
    address operator = makeAddr("operator");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        vm.startPrank(operator);
        pool = new Pool();
        lender = new Lender(pool);
        vm.stopPrank();
        vm.deal(operator, 100 ether);
        vm.prank(operator);
        lender.fund{value: 50 ether}();
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.prank(alice);
        pool.deposit{value: 10 ether}();
    }

    function addAll(address who) internal {
        uint256 shares = pool.balanceOf(who);
        vm.startPrank(who);
        pool.approve(address(lender), shares);
        lender.addCollateral(shares);
        vm.stopPrank();
    }

    function earn(uint256 amount) internal {
        vm.prank(operator);
        pool.addEarnings{value: amount}();
    }

    function test_SharesAndTheirWorth() public {
        assertEq(pool.balanceOf(alice), 10 ether);
        assertEq(pool.pricePerShare(), 1e18);
        earn(5 ether);
        assertEq(pool.pricePerShare(), 1.5e18);
        vm.prank(bob);
        pool.deposit{value: 3 ether}();
        assertEq(pool.balanceOf(bob), 2 ether);
        assertEq(pool.totalShares(), 12 ether);
        assertEq(pool.totalAssets(), 18 ether);
    }

    function test_WithdrawPaysWhatSharesAreWorth() public {
        earn(5 ether);
        vm.startPrank(alice);
        pool.withdraw(4 ether);
        assertEq(alice.balance, 6 ether);
        assertEq(pool.pricePerShare(), 1.5e18);
        pool.withdraw(6 ether);
        assertEq(alice.balance, 15 ether);
        vm.expectRevert();
        pool.withdraw(1);
        vm.stopPrank();
        assertEq(pool.totalShares(), 0);
        assertEq(address(pool).balance, 0);
    }

    function test_SharesCanBePassedOn() public {
        vm.prank(alice);
        pool.transfer(bob, 2 ether);
        vm.prank(bob);
        pool.approve(address(this), 1 ether);
        pool.transferFrom(bob, alice, 1 ether);
        vm.expectRevert();
        pool.transferFrom(bob, alice, 1);
        assertEq(pool.balanceOf(bob), 1 ether);
        assertEq(pool.balanceOf(alice), 9 ether);
    }

    function test_OnlyTheOperatorAddsEarnings() public {
        vm.prank(bob);
        vm.expectRevert();
        pool.addEarnings{value: 1 ether}();
    }

    function test_BorrowUpToTheLimitAndRepay() public {
        addAll(alice);
        assertEq(lender.limitOf(alice), 8 ether);
        vm.startPrank(alice);
        vm.expectRevert();
        lender.borrow(8 ether + 1);
        lender.borrow(5 ether);
        lender.borrow(3 ether);
        assertEq(alice.balance, 8 ether);
        assertEq(lender.debtOf(alice), 8 ether);
        vm.expectRevert();
        lender.removeCollateral(1 ether);
        lender.repay{value: 4 ether}();
        lender.removeCollateral(5 ether);
        vm.expectRevert();
        lender.removeCollateral(1);
        lender.repay{value: 4 ether}();
        lender.removeCollateral(5 ether);
        vm.stopPrank();
        assertEq(pool.balanceOf(alice), 10 ether);
        assertEq(address(lender).balance, 50 ether);
    }

    function test_EarningsRaiseTheLimit() public {
        addAll(alice);
        earn(5 ether);
        assertEq(lender.limitOf(alice), 12 ether);
        vm.prank(alice);
        lender.borrow(12 ether);
    }

    function test_SeveralBorrowers() public {
        vm.prank(bob);
        pool.deposit{value: 10 ether}();
        addAll(alice);
        addAll(bob);
        vm.prank(alice);
        lender.borrow(8 ether);
        vm.prank(bob);
        lender.borrow(8 ether);
        assertEq(lender.collateralOf(bob), 10 ether);
        assertEq(address(lender).balance, 34 ether);
    }

    function test_OnlyTheOwnerTakesBackFunds() public {
        vm.prank(bob);
        vm.expectRevert();
        lender.defund(1 ether);
        vm.prank(operator);
        lender.defund(50 ether);
        assertEq(operator.balance, 100 ether);
    }
}
