// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Amm} from "../src/Amm.sol";
import {Arbitrageur, FlashLender} from "../src/FlashLoan.sol";

/// Takes the money and gives back `short` less than it owes.
contract Defaulter {
    uint256 public immutable short;

    constructor(uint256 short_) {
        short = short_;
    }

    function onFlashLoan(address, Token token, uint256 amount, uint256 fee, bytes calldata) external returns (bytes32) {
        token.approve(msg.sender, amount + fee - short);
        return FlashLender(msg.sender).CALLBACK();
    }
}

contract FlashTest is Test {
    Token weth;
    Token usd;
    Amm cheap; // 2,000 USD per WETH
    Amm dear; // 2,200 USD per WETH
    FlashLender lender;
    Arbitrageur arb;

    function setUp() public {
        weth = new Token("Wrapped Ether", "WETH");
        usd = new Token("Dollar", "USD");
        cheap = _pool(100 ether, 200_000 ether);
        dear = _pool(50 ether, 110_000 ether);
        lender = new FlashLender(usd, 9);
        usd.mint(address(lender), 500_000 ether);
        arb = new Arbitrageur(lender);
    }

    function _pool(uint256 a, uint256 b) internal returns (Amm pool) {
        pool = new Amm(weth, usd, 30);
        weth.mint(address(this), a);
        usd.mint(address(this), b);
        weth.approve(address(pool), a);
        usd.approve(address(pool), b);
        pool.addLiquidity(a, b);
    }

    /// x*y=k with a 0.3% fee, written out again so the pool is not checked against itself.
    function _out(uint256 x, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        return (x * 997 * rOut) / (rIn * 1000 + x * 997);
    }

    function test_ArbitrageKeepsTheDifference() public {
        uint256 amount = 5_000 ether;
        uint256 bought = _out(amount, 200_000 ether, 100 ether);
        uint256 sold = _out(bought, 50 ether, 110_000 ether);
        uint256 fee = 4.5 ether; // 0.09% of 5,000
        uint256 profit = arb.run(cheap, dear, amount, 0);
        assertEq(profit, sold - amount - fee);
        assertEq(usd.balanceOf(address(this)), profit);
        assertEq(usd.balanceOf(address(lender)), 500_000 ether + fee);
        assertEq(usd.balanceOf(address(arb)), 0);
    }

    function test_RevertWhen_TooBigToRepay_NothingChanges() public {
        uint256 amount = 100_000 ether;
        uint256 sold = _out(_out(amount, 200_000 ether, 100 ether), 50 ether, 110_000 ether);
        vm.expectRevert(abi.encodeWithSelector(FlashLender.NotRepaid.selector, amount + 90 ether, sold));
        arb.run(cheap, dear, amount, 0);
        assertEq(usd.balanceOf(address(lender)), 500_000 ether);
        assertEq(cheap.reserve1(), 200_000 ether);
        assertEq(dear.reserve0(), 50 ether);
    }

    function test_RevertWhen_WrongWayRound() public {
        vm.expectPartialRevert(FlashLender.NotRepaid.selector);
        arb.run(dear, cheap, 1_000 ether, 0);
    }

    function test_RevertWhen_ProfitBelowMinimum() public {
        vm.expectPartialRevert(Arbitrageur.Unprofitable.selector);
        arb.run(cheap, dear, 1_000 ether, 1_000 ether);
    }

    function test_RevertWhen_NotRepaidInFull() public {
        Defaulter d = new Defaulter(1);
        usd.mint(address(d), 100 ether); // it can afford the fee, it just does not approve it
        vm.expectRevert();
        lender.flashLoan(address(d), 1_000 ether, "");
        assertEq(usd.balanceOf(address(lender)), 500_000 ether);
    }

    function test_RevertWhen_OthersDriveTheArbitrageur() public {
        vm.prank(makeAddr("mallory"));
        vm.expectRevert(Arbitrageur.NotAllowed.selector);
        arb.run(cheap, dear, 1 ether, 0);
        vm.expectRevert(Arbitrageur.NotAllowed.selector);
        lender.flashLoan(address(arb), 1 ether, abi.encode(cheap, dear));
    }

    /// The best size for two constant-product pools has a closed form:
    ///   out(x) = x*N / (D + x*M), best x = (sqrt(N*D / (1 + f)) - D) / M
    /// with N = g^2 wA uB, D = wB uA, M = g wB + g^2 wA, g = 0.997, f = 0.0009.
    function testFuzz_ClosedFormSizeIsBest(uint256 delta) public {
        uint256 n = uint256(997 * 997) * 100 * 110_000; // scaled by 1e6
        uint256 d = uint256(1_000_000) * 50 * 200_000;
        uint256 m = uint256(997 * 1000) * 50 + uint256(997 * 997) * 100;
        uint256 best = ((_sqrt((n * d / 10_009) * 10_000) - d) * 1 ether) / m;
        delta = bound(delta, best / 100, best / 2);
        uint256 atBest = _profit(best);
        assertGt(atBest, _profit(best - delta));
        assertGt(atBest, _profit(best + delta));
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        z = y;
        for (uint256 x = y / 2 + 1; x < z; x = (y / x + x) / 2) {
            z = x;
        }
    }

    function _profit(uint256 amount) internal returns (uint256 p) {
        uint256 id = vm.snapshotState();
        p = arb.run(cheap, dear, amount, 0);
        vm.revertToState(id);
    }

    function testFuzz_LenderNeverLoses(uint256 amount) public {
        amount = bound(amount, 0, 500_000 ether);
        try arb.run(cheap, dear, amount, 0) {} catch {}
        assertGe(usd.balanceOf(address(lender)), 500_000 ether);
    }
}
