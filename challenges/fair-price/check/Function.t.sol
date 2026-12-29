// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Pool} from "../src/Pool.sol";
import {Lender} from "../src/Lender.sol";

contract FunctionTest is Test {
    Token gem;
    Token usd;
    Pool pool;
    Lender lender;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint256 time = 1_000_000;

    function setUp() public {
        vm.warp(time);
        gem = new Token("Gem");
        usd = new Token("Dollar");
        pool = new Pool(gem, usd);
        lender = new Lender(gem, usd, pool);

        gem.mint(address(this), 1_000e18);
        usd.mint(address(this), 10_000e18);
        gem.approve(address(pool), type(uint256).max);
        usd.approve(address(pool), type(uint256).max);
        pool.seed(1_000e18, 10_000e18);
        usd.mint(address(lender), 5_000e18);
        usd.mint(address(this), 100_000e18);
        gem.mint(address(this), 10_000e18);

        address[2] memory users = [alice, bob];
        for (uint256 n; n < 2; n++) {
            gem.mint(users[n], 100e18);
            vm.startPrank(users[n]);
            gem.approve(address(lender), type(uint256).max);
            usd.approve(address(lender), type(uint256).max);
            vm.stopPrank();
        }

        // Some ordinary trading, then a quiet day.
        for (uint256 n; n < 5; n++) {
            later(1 hours);
            pool.sellGem(pool.buyGem(10e18, 0), 0);
        }
        later(1 days);
    }

    function later(uint256 passed) internal {
        time += passed;
        vm.warp(time);
        vm.roll(block.number + passed / 12);
    }

    function deposit(address who, uint256 amount) internal {
        vm.prank(who);
        lender.deposit(amount);
    }

    function borrow(address who, uint256 amount) internal {
        vm.prank(who);
        lender.borrow(amount);
    }

    function refuseBorrow(address who, uint256 amount) internal {
        vm.prank(who);
        vm.expectRevert();
        lender.borrow(amount);
    }

    function test_LendsHalfTheValue() public {
        deposit(alice, 100e18);
        borrow(alice, 495e18);
        assertEq(usd.balanceOf(alice), 495e18);
        assertEq(lender.debtOf(alice), 495e18);
        refuseBorrow(alice, 15e18);
    }

    function test_ASmallTradeDoesNotStopLending() public {
        deposit(alice, 100e18);
        pool.buyGem(20e18, 0);
        borrow(alice, 490e18);
    }

    function test_ALoanCanBeRepaidAndTheGemTakenBack() public {
        deposit(alice, 100e18);
        borrow(alice, 400e18);
        vm.prank(alice);
        vm.expectRevert();
        lender.withdraw(100e18);
        vm.startPrank(alice);
        lender.repay(400e18);
        lender.withdraw(100e18);
        vm.stopPrank();
        assertEq(gem.balanceOf(alice), 100e18);
        assertEq(lender.debtOf(alice), 0);
    }

    function test_GemThatIsNotNeededCanBeTakenBack() public {
        deposit(alice, 100e18);
        borrow(alice, 200e18);
        vm.prank(alice);
        lender.withdraw(55e18);
        assertEq(lender.collateralOf(alice), 45e18);
        vm.prank(alice);
        vm.expectRevert();
        lender.withdraw(10e18);
    }

    function test_EveryoneHasTheirOwnAccount() public {
        deposit(alice, 100e18);
        deposit(bob, 50e18);
        borrow(bob, 240e18);
        borrow(alice, 490e18);
        refuseBorrow(bob, 20e18);
        assertEq(lender.debtOf(bob), 240e18);
    }

    function test_AContractCanBorrow() public {
        Wallet wallet = new Wallet();
        gem.mint(address(wallet), 100e18);
        wallet.borrow(lender, gem, 100e18, 490e18);
        assertEq(usd.balanceOf(address(wallet)), 490e18);
        wallet.withdraw(lender, 1e18);
    }

    function test_ThePoolTrades() public {
        uint256 start = pool.price();
        uint256 got = pool.buyGem(100e18, 0);
        assertApproxEqRel(got, 9.87e18, 0.01e18);
        assertGt(pool.price(), start);
        pool.sellGem(got, 0);
        assertApproxEqRel(pool.price(), start, 0.01e18);
        vm.expectRevert();
        pool.buyGem(100e18, 20e18);
    }

    function test_FollowsAPriceThatHasReallyRisen() public {
        for (uint256 n; n < 8; n++) {
            pool.buyGem(pool.reserveUsd() / 10, 0);
        }
        aWeek();
        uint256 value = 100e18 * pool.price() / 1e18;
        assertGt(value, 2_500e18, "the price has risen a lot");
        deposit(alice, 100e18);
        borrow(alice, value * 48 / 100);
        refuseBorrow(alice, value * 4 / 100);
    }

    function test_FollowsAPriceThatHasReallyFallen() public {
        for (uint256 n; n < 8; n++) {
            pool.sellGem(pool.reserveGem() / 10, 0);
        }
        aWeek();
        uint256 value = 100e18 * pool.price() / 1e18;
        deposit(alice, 100e18);
        refuseBorrow(alice, value * 52 / 100);
        borrow(alice, value * 48 / 100);
    }

    /// Seven days with a little trading on each.
    function aWeek() internal {
        for (uint256 n; n < 7; n++) {
            later(1 days);
            pool.sellGem(pool.buyGem(1e18, 0), 0);
        }
        later(1 days);
    }
}

/// An account that is a contract, as many wallets are.
contract Wallet {
    function borrow(Lender lender, Token gem, uint256 collateral, uint256 amount) external {
        gem.approve(address(lender), collateral);
        lender.deposit(collateral);
        lender.borrow(amount);
    }

    function withdraw(Lender lender, uint256 amount) external {
        lender.withdraw(amount);
    }
}
