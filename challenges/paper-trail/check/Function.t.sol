// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {GrantFund} from "../src/GrantFund.sol";

contract FunctionTest is Test {
    GrantFund fund;
    address manager;
    uint256 managerKey;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        (manager, managerKey) = makeAddrAndKey("boss");
        fund = new GrantFund(manager);
        vm.deal(address(this), 20 ether);
        (bool ok,) = address(fund).call{value: 10 ether}("");
        assertTrue(ok);
    }

    function _sign(uint256 key, address to, uint256 amount) private view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, fund.voucherHash(to, amount));
        return abi.encodePacked(r, s, v);
    }

    function test_KnowsItsManager() public view {
        assertEq(fund.manager(), manager);
    }

    function test_AVoucherPaysItsRecipient() public {
        bytes memory sig = _sign(managerKey, alice, 3 ether);
        vm.prank(alice);
        fund.claim(3 ether, sig);
        assertEq(alice.balance, 3 ether);
        assertEq(address(fund).balance, 7 ether);
    }

    function test_AVoucherPaysOnce() public {
        bytes memory sig = _sign(managerKey, alice, 3 ether);
        vm.startPrank(alice);
        fund.claim(3 ether, sig);
        vm.expectRevert();
        fund.claim(3 ether, sig);
    }

    function test_SeveralVouchersCanBeClaimed() public {
        bytes memory a = _sign(managerKey, alice, 1 ether);
        bytes memory b = _sign(managerKey, bob, 2 ether);
        vm.prank(alice);
        fund.claim(1 ether, a);
        vm.prank(bob);
        fund.claim(2 ether, b);
        bytes memory c = _sign(managerKey, alice, 4 ether);
        vm.prank(alice);
        fund.claim(4 ether, c);
        assertEq(alice.balance, 5 ether);
        assertEq(bob.balance, 2 ether);
    }

    function test_NobodyElseCanUseIt() public {
        bytes memory sig = _sign(managerKey, alice, 3 ether);
        vm.prank(bob);
        vm.expectRevert();
        fund.claim(3 ether, sig);
    }

    function test_TheAmountCannotBeChanged() public {
        bytes memory sig = _sign(managerKey, alice, 3 ether);
        vm.prank(alice);
        vm.expectRevert();
        fund.claim(4 ether, sig);
    }

    function test_OnlyTheManagerCanGrant() public {
        (, uint256 otherKey) = makeAddrAndKey("other");
        bytes memory sig = _sign(otherKey, alice, 3 ether);
        vm.prank(alice);
        vm.expectRevert();
        fund.claim(3 ether, sig);
    }
}
