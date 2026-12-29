// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Riddle} from "../src/Riddle.sol";

contract FunctionTest is Test {
    Riddle riddle;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    bytes32 constant SALT = keccak256("salt");

    function setUp() public {
        vm.roll(1000);
        riddle = new Riddle{value: 10 ether}(keccak256("echo"));
    }

    function commit(address who, string memory answer) internal {
        vm.startPrank(who, who);
        riddle.commit(riddle.seal(answer, SALT));
        vm.stopPrank();
    }

    function claim(address who, string memory answer) internal {
        vm.prank(who, who);
        riddle.claim(answer, SALT);
    }

    function later() internal {
        vm.roll(vm.getBlockNumber() + 10);
    }

    function test_TheRightAnswerIsPaid() public {
        commit(alice, "echo");
        later();
        claim(alice, "echo");
        assertEq(alice.balance, 10 ether);
    }

    function test_AWrongAnswerIsNot() public {
        commit(alice, "wind");
        later();
        vm.prank(alice, alice);
        vm.expectRevert();
        riddle.claim("wind", SALT);
        // And may try again.
        commit(alice, "echo");
        later();
        claim(alice, "echo");
        assertEq(alice.balance, 10 ether);
    }

    function test_ClaimingNeedsACommitment() public {
        later();
        vm.prank(alice, alice);
        vm.expectRevert();
        riddle.claim("echo", SALT);
    }

    function test_AnotherPersonsCommitmentIsNoUse() public {
        vm.prank(alice, alice);
        bytes32 hers = riddle.seal("echo", SALT);
        vm.prank(bob, bob);
        riddle.commit(hers);
        later();
        vm.prank(bob, bob);
        vm.expectRevert();
        riddle.claim("echo", SALT);
    }

    function test_TheRewardGoesOnce() public {
        commit(alice, "echo");
        commit(bob, "echo");
        later();
        claim(bob, "echo");
        vm.prank(alice, alice);
        vm.expectRevert();
        riddle.claim("echo", SALT);
        assertEq(bob.balance, 10 ether);
        assertEq(address(riddle).balance, 0);
    }

    function test_TheSponsorTakesBackOnlyAfterAMonth() public {
        vm.expectRevert();
        riddle.reclaim();
        vm.warp(block.timestamp + 30 days);
        vm.prank(alice, alice);
        vm.expectRevert();
        riddle.reclaim();
        uint256 before = address(this).balance;
        riddle.reclaim();
        assertEq(address(this).balance - before, 10 ether);
    }

    receive() external payable {}
}
