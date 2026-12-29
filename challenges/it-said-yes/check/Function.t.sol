// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "../src/IERC20.sol";
import {Token} from "../src/Token.sol";
import {SavingsBox} from "../src/SavingsBox.sol";

/// A token of the other kind: it reverts when it cannot do what you ask.
contract StrictToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract FunctionTest is Test {
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    Token quiet;
    StrictToken strict;
    SavingsBox[2] boxes;
    IERC20[2] tokens;

    function setUp() public {
        quiet = new Token();
        strict = new StrictToken();
        tokens[0] = quiet;
        tokens[1] = IERC20(address(strict));
        quiet.mint(alice, 100);
        strict.mint(alice, 100);
        for (uint256 i; i < 2; i++) {
            boxes[i] = new SavingsBox(tokens[i]);
            vm.prank(alice);
            tokens[i].approve(address(boxes[i]), type(uint256).max);
        }
    }

    function test_SaveAndTakeOut() public {
        for (uint256 i; i < 2; i++) {
            vm.startPrank(alice);
            boxes[i].save(60);
            assertEq(boxes[i].savedBy(alice), 60);
            assertEq(boxes[i].totalSaved(), 60);
            assertEq(tokens[i].balanceOf(address(boxes[i])), 60);
            boxes[i].takeOut(25);
            boxes[i].takeOut(35);
            vm.stopPrank();
            assertEq(tokens[i].balanceOf(alice), 100);
            assertEq(boxes[i].savedBy(alice), 0);
            assertEq(boxes[i].totalSaved(), 0);
        }
    }

    function test_APresentBelongsToTheOneNamed() public {
        for (uint256 i; i < 2; i++) {
            vm.prank(alice);
            boxes[i].saveFor(bob, 40);
            assertEq(boxes[i].savedBy(bob), 40);
            assertEq(boxes[i].savedBy(alice), 0);
            vm.prank(alice);
            vm.expectRevert();
            boxes[i].takeOut(1);
            vm.prank(bob);
            boxes[i].takeOut(40);
            assertEq(tokens[i].balanceOf(bob), 40);
        }
    }

    function test_NobodyTakesMoreThanTheirs() public {
        for (uint256 i; i < 2; i++) {
            vm.startPrank(alice);
            boxes[i].save(10);
            vm.expectRevert();
            boxes[i].takeOut(11);
            vm.stopPrank();
        }
    }
}
