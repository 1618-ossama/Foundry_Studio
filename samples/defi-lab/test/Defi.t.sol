// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Amm} from "../src/Amm.sol";
import {Lending, Oracle} from "../src/Lending.sol";

contract AmmTest is Test {
    Token weth;
    Token usd;
    Amm amm;

    function setUp() public {
        weth = new Token("Wrapped Ether", "WETH");
        usd = new Token("Dollar", "USD");
        amm = new Amm(weth, usd, 30);
        weth.mint(address(this), 1e27);
        usd.mint(address(this), 1e30);
        weth.approve(address(amm), type(uint256).max);
        usd.approve(address(amm), type(uint256).max);
        amm.addLiquidity(100 ether, 200_000 ether);
    }

    function test_SwapMovesPrice() public {
        uint256 before = amm.spotPrice();
        uint256 out = amm.swap(true, 10 ether, 0);
        assertApproxEqAbs(out, 18_132.2 ether, 1 ether);
        assertLt(amm.spotPrice(), before);
    }

    function test_RevertWhen_SlippageExceeded() public {
        uint256 expected = amm.quote(true, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(Amm.Slippage.selector, expected, expected + 1));
        amm.swap(true, 1 ether, expected + 1);
    }

    function testFuzz_KNeverDecreases(bool dir, uint256 amount) public {
        amount = bound(amount, 1, 1e24);
        uint256 k = amm.reserve0() * amm.reserve1();
        amm.swap(dir, amount, 0);
        assertGe(amm.reserve0() * amm.reserve1(), k);
    }

    function testFuzz_RoundTripNeverProfits(uint256 amount) public {
        amount = bound(amount, 1e6, 1e24);
        uint256 out = amm.swap(true, amount, 0);
        assertLe(amm.swap(false, out, 0), amount);
    }
}

contract LendingTest is Test {
    Token weth;
    Token usd;
    Oracle oracle;
    Lending pool;
    address alice = makeAddr("alice");
    address keeper = makeAddr("keeper");

    function setUp() public {
        weth = new Token("Wrapped Ether", "WETH");
        usd = new Token("Dollar", "USD");
        oracle = new Oracle(2_000e18);
        pool = new Lending(weth, usd, oracle, 0.05e18);
        usd.mint(address(pool), 1_000_000 ether);
        usd.mint(keeper, 1_000_000 ether);
        weth.mint(alice, 10 ether);
        vm.prank(keeper);
        usd.approve(address(pool), type(uint256).max);
        vm.startPrank(alice);
        weth.approve(address(pool), type(uint256).max);
        usd.approve(address(pool), type(uint256).max);
        pool.deposit(10 ether);
        vm.stopPrank();
    }

    function test_RevertWhen_BorrowingAboveLtv() public {
        vm.prank(alice);
        vm.expectRevert(Lending.ExceedsLtv.selector);
        pool.borrow(15_001 ether);
    }

    function test_InterestAccrues() public {
        vm.prank(alice);
        pool.borrow(10_000 ether);
        skip(365 days);
        assertApproxEqRel(pool.debtOf(alice), 10_500 ether, 1e12);
    }

    function test_LiquidationAfterPriceDrop() public {
        vm.prank(alice);
        pool.borrow(15_000 ether);
        vm.expectRevert();
        vm.prank(keeper);
        pool.liquidate(alice, 1 ether);

        oracle.setPrice(1_800e18);
        assertLt(pool.healthFactor(alice), 1e18);
        vm.prank(keeper);
        uint256 seized = pool.liquidate(alice, 7_500 ether);
        assertEq(seized, 4.375 ether);
        assertGt(pool.healthFactor(alice), 1e18);
    }

    function testFuzz_FullRepayClearsDebt(uint96 amount, uint32 elapsed) public {
        uint256 borrowed = bound(amount, 1, 15_000 ether);
        vm.prank(alice);
        pool.borrow(borrowed);
        skip(elapsed);
        usd.mint(alice, pool.debtOf(alice));
        vm.startPrank(alice);
        pool.repay(type(uint256).max);
        pool.withdraw(10 ether);
        vm.stopPrank();
        assertEq(pool.debtOf(alice), 0);
        assertEq(weth.balanceOf(alice), 10 ether);
    }
}

contract AmmHandler is Test {
    Amm immutable amm;
    uint256 public swaps;

    constructor(Amm a) {
        amm = a;
        a.token0().approve(address(a), type(uint256).max);
        a.token1().approve(address(a), type(uint256).max);
    }

    function swap(bool dir, uint256 amount) external {
        amount = bound(amount, 1, 1e24);
        (dir ? amm.token0() : amm.token1()).mint(address(this), amount);
        amm.swap(dir, amount, 0);
        swaps++;
    }
}

contract AmmInvariants is Test {
    Amm amm;
    uint256 initialK;

    function setUp() public {
        Token a = new Token("A", "A");
        Token b = new Token("B", "B");
        amm = new Amm(a, b, 30);
        a.mint(address(this), 100 ether);
        b.mint(address(this), 100 ether);
        a.approve(address(amm), 100 ether);
        b.approve(address(amm), 100 ether);
        amm.addLiquidity(100 ether, 100 ether);
        initialK = amm.reserve0() * amm.reserve1();
        targetContract(address(new AmmHandler(amm)));
    }

    function invariant_KNeverBelowInitial() public view {
        assertGe(amm.reserve0() * amm.reserve1(), initialK);
    }

    function invariant_ReservesAreBacked() public view {
        assertGe(amm.token0().balanceOf(address(amm)), amm.reserve0());
        assertGe(amm.token1().balanceOf(address(amm)), amm.reserve1());
    }
}
