// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {LuckyNumber} from "../src/LuckyNumber.sol";

contract FunctionTest is Test {
    LuckyNumber game;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        vm.roll(1000);
        game = new LuckyNumber{value: 100 ether}();
        vm.deal(alice, 1 ether);
        vm.deal(bob, 1 ether);
    }

    function play(address who, uint256 guess) internal {
        vm.prank(who, who);
        game.play{value: 1 ether}(guess);
    }

    function later() internal {
        vm.roll(vm.getBlockNumber() + 10);
    }

    function test_ABetNeedsTheStakeAndANumberInRange() public {
        vm.startPrank(alice, alice);
        vm.expectRevert();
        game.play{value: 0.5 ether}(3);
        vm.expectRevert();
        game.play{value: 1 ether}(0);
        vm.expectRevert();
        game.play{value: 1 ether}(11);
    }

    function test_OneOpenBetEach() public {
        vm.deal(alice, 2 ether);
        play(alice, 3);
        vm.prank(alice, alice);
        vm.expectRevert();
        game.play{value: 1 ether}(4);
        play(bob, 4);
    }

    function test_ABetIsSettledOnce() public {
        play(alice, 3);
        later();
        vm.prank(bob, bob);
        game.settle(alice);
        vm.expectRevert();
        game.settle(alice);
        vm.expectRevert();
        game.settle(bob);
    }

    /// Some guesses win and most do not, and a winner gets exactly the prize, once.
    function test_RightGuessesArePaid() public {
        uint256 wins;
        for (uint160 i = 1; i <= 100; i++) {
            address player = address(i + 10_000);
            vm.deal(player, 1 ether);
            play(player, 7);
            later();
            bool won = game.settle(player);
            if (won) {
                wins++;
                vm.prank(player, player);
                game.withdraw();
            }
            assertEq(player.balance, won ? 8 ether : 0);
            vm.prank(player, player);
            vm.expectRevert();
            game.withdraw();
        }
        assertGt(wins, 0, "nobody ever wins");
        assertLt(wins, 40, "far too many win");
    }

    /// Leaving a bet unsettled must not be a way to get the stake back.
    function test_AForgottenBetIsNotRefunded() public {
        play(alice, 3);
        vm.roll(vm.getBlockNumber() + 300);
        try game.settle(alice) {} catch {}
        assertEq(alice.balance, 0);
        assertTrue(game.winnings(alice) == 0 || game.winnings(alice) == 8 ether);
    }

    function test_OpenBetsAreCoveredByTheBank() public {
        play(alice, 3);
        vm.expectRevert();
        game.cashOut(100 ether);
        uint256 before = address(this).balance;
        game.cashOut(93 ether);
        assertEq(address(this).balance - before, 93 ether);
    }

    function test_NoBetTheBankCannotPay() public {
        game.cashOut(100 ether);
        vm.prank(alice, alice);
        vm.expectRevert();
        game.play{value: 1 ether}(3);
    }

    function test_OnlyTheHouseCashesOut() public {
        vm.prank(alice, alice);
        vm.expectRevert();
        game.cashOut(1 ether);
    }

    receive() external payable {}
}
