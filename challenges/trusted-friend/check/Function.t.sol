// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {CoopFund} from "../src/CoopFund.sol";

contract Shop {
    address public payer;
    uint256 public note;
    uint256 public received;

    function onPayment(address payer_, uint256 note_) external payable {
        payer = payer_;
        note = note_;
        received += msg.value;
    }
}

contract FunctionTest is Test {
    CoopFund fund;
    address alice = makeAddr("alice");
    address dora = makeAddr("dora");
    address emil = makeAddr("emil");
    address fay = makeAddr("fay");

    function setUp() public {
        fund = new CoopFund([dora, emil, fay]);
        vm.deal(alice, 5 ether);
        vm.prank(alice);
        fund.deposit{value: 5 ether}();
        vm.deal(address(this), 10 ether);
        fund.donate{value: 10 ether}();
    }

    function _carry(bytes memory action) private {
        vm.prank(dora);
        uint256 id = fund.propose(action);
        vm.prank(dora);
        fund.approve(id);
        vm.prank(emil);
        fund.approve(id);
    }

    function test_DepositAndWithdraw() public {
        vm.startPrank(alice);
        fund.withdraw(2 ether);
        assertEq(alice.balance, 2 ether);
        assertEq(fund.balanceOf(alice), 3 ether);
        vm.expectRevert();
        fund.withdraw(4 ether);
    }

    function test_APaymentTellsTheReceiver() public {
        Shop shop = new Shop();
        vm.prank(alice);
        fund.pay(address(shop), 1 ether, Shop.onPayment.selector, 42);
        assertEq(shop.payer(), alice);
        assertEq(shop.note(), 42);
        assertEq(shop.received(), 1 ether);
        assertEq(fund.balanceOf(alice), 4 ether);
    }

    function test_NobodyPaysMoreThanTheyHave() public {
        Shop shop = new Shop();
        vm.prank(alice);
        vm.expectRevert();
        fund.pay(address(shop), 6 ether, Shop.onPayment.selector, 1);
    }

    function test_TwoCouncillorsGrantFromTheReserve() public {
        _carry(abi.encodeWithSignature("grant(address,uint256)", alice, 4 ether));
        assertEq(fund.reserve(), 6 ether);
        assertEq(fund.balanceOf(alice), 9 ether);
    }

    function test_TwoCouncillorsAppoint() public {
        address gil = makeAddr("gil");
        _carry(abi.encodeWithSignature("appoint(address,uint256)", gil, 2));
        assertEq(fund.council(2), gil);
        vm.prank(gil);
        fund.propose("");
        vm.prank(fay);
        vm.expectRevert();
        fund.propose("");
    }

    function test_OneCouncillorIsNotEnough() public {
        vm.startPrank(dora);
        uint256 id = fund.propose(abi.encodeWithSignature("grant(address,uint256)", dora, 1 ether));
        fund.approve(id);
        assertEq(fund.reserve(), 10 ether);
        vm.expectRevert();
        fund.approve(id);
    }

    function test_OthersHaveNoSay() public {
        vm.prank(dora);
        uint256 id = fund.propose(abi.encodeWithSignature("grant(address,uint256)", alice, 1 ether));
        vm.startPrank(alice);
        vm.expectRevert();
        fund.propose("");
        vm.expectRevert();
        fund.approve(id);
    }
}
