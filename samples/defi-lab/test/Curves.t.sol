// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Amm} from "../src/Amm.sol";
import {RangePool} from "../src/RangePool.sol";
import {StableSwap} from "../src/StableSwap.sol";

contract RangeTest is Test {
    Token weth;
    Token usd;
    RangePool pool;

    function setUp() public {
        weth = new Token("Wrapped Ether", "WETH");
        usd = new Token("Dollar", "USD");
        pool = new RangePool(weth, usd, 0, 2_500e18);
        weth.mint(address(this), 1e30);
        usd.mint(address(this), 1e30);
        weth.approve(address(pool), type(uint256).max);
        usd.approve(address(pool), type(uint256).max);
    }

    // sqrt(1600) = 40, sqrt(2500) = 50, sqrt(3600) = 60: every amount below is exact by hand.
    function _position() internal returns (uint256 id) {
        // L = 3000: WETH = 3000 * (1/50 - 1/60) = 10, USD = 3000 * (50 - 40) = 30,000.
        (id,,) = pool.addPosition(1_600e18, 3_600e18, type(uint128).max, 30_000 ether);
    }

    function test_AmountsFollowTheRange() public {
        uint256 id = _position();
        assertEq(pool.position(id).liquidity, 3_000 ether);
        (uint256 a0, uint256 a1) = pool.amountsOf(id);
        assertApproxEqAbs(a0, 10 ether, 1e6);
        assertEq(a1, 30_000 ether);
    }

    function test_SwapUpToTheRangeEndSellsAllTheWeth() public {
        uint256 id = _position();
        // Price 2500 -> 3600 takes 3000 * (60 - 50) = 30,000 USD and gives the whole 10 WETH.
        (uint256 out, uint256 used) = pool.swap(false, 40_000 ether, 0);
        assertApproxEqAbs(out, 10 ether, 1e6);
        assertApproxEqAbs(used, 30_000 ether, 1e6, "the rest is not taken");
        assertEq(pool.price(), 3_600e18);
        (uint256 a0, uint256 a1) = pool.amountsOf(id);
        assertEq(a0, 0);
        assertApproxEqAbs(a1, 60_000 ether, 1e6);
    }

    function test_PartialSwapMovesSqrtPrice() public {
        _position();
        // 15,000 USD moves sqrtP by 15,000 / 3000 = 5 to 55; WETH out = 3000 * (1/50 - 1/55).
        (uint256 out,) = pool.swap(false, 15_000 ether, 0);
        assertEq(pool.sqrtPrice(), 55e18);
        assertApproxEqAbs(out, uint256(60 ether) - uint256(3_000 ether) / 55, 1e6);
    }

    function test_FullRangeIsConstantProduct() public {
        Amm amm = new Amm(weth, usd, 30);
        weth.approve(address(amm), type(uint256).max);
        usd.approve(address(amm), type(uint256).max);
        amm.addLiquidity(100 ether, 250_000 ether);
        RangePool full = new RangePool(weth, usd, 30, 2_500e18);
        weth.approve(address(full), type(uint256).max);
        usd.approve(address(full), type(uint256).max);
        full.addPosition(1e6, 1e30, 100 ether, 250_000 ether);
        (uint256 out,) = full.swap(true, 10 ether, 0);
        // The range is huge but not infinite, so the two differ only in the sixth digit.
        assertApproxEqRel(out, amm.quote(true, 10 ether), 1e13);
    }

    function test_FeesGoToActivePositions() public {
        RangePool p = new RangePool(weth, usd, 100, 2_500e18);
        weth.approve(address(p), type(uint256).max);
        usd.approve(address(p), type(uint256).max);
        (uint256 wide,,) = p.addPosition(1_600e18, 3_600e18, type(uint128).max, 30_000 ether);
        (uint256 away,,) = p.addPosition(4_900e18, 6_400e18, 10 ether, 0);
        p.swap(false, 10_000 ether, 0);
        assertApproxEqAbs(p.position(wide).fees1, 100 ether, 1e3, "1% of the input");
        assertEq(p.position(away).fees1, 0);
    }

    function test_CrossesAGapBetweenRanges() public {
        _position(); // up to 3600
        pool.addPosition(4_900e18, 6_400e18, 7 ether, 0); // sqrt 70..80, L = 7 / (1/70 - 1/80) = 3920
        (uint256 out,) = pool.swap(false, 30_000 ether + 3_920 ether, 0);
        assertApproxEqAbs(pool.sqrtPrice(), 71e18, 1e6);
        assertApproxEqAbs(out, 10 ether + uint256(3_920 ether) / 70 - uint256(3_920 ether) / 71, 1e9);
    }

    function test_RevertWhen_NothingToTradeAgainst() public {
        vm.expectRevert(RangePool.NoLiquidity.selector);
        pool.swap(true, 1 ether, 0);
    }

    function test_RevertWhen_NotTheOwner() public {
        uint256 id = _position();
        vm.prank(makeAddr("mallory"));
        vm.expectRevert(RangePool.NotOwner.selector);
        pool.removePosition(id);
    }

    function testFuzz_RoundTripNeverProfits(uint256 amount) public {
        _position();
        amount = bound(amount, 1e12, 20 ether);
        uint256 wethBefore = weth.balanceOf(address(this));
        (uint256 out,) = pool.swap(true, amount, 0);
        pool.swap(false, out, 0);
        assertLe(weth.balanceOf(address(this)), wethBefore);
    }
}

contract RangeHandler is Test {
    RangePool public immutable pool;
    Token immutable t0;
    Token immutable t1;

    constructor(RangePool p) {
        pool = p;
        t0 = p.token0();
        t1 = p.token1();
        t0.approve(address(p), type(uint256).max);
        t1.approve(address(p), type(uint256).max);
    }

    function add(uint256 low, uint256 width, uint256 size) external {
        low = bound(low, 100, 6_000);
        uint256 high = low + bound(width, 1, 4_000);
        size = bound(size, 1e15, 1e21);
        t0.mint(address(this), size);
        t1.mint(address(this), size * 2_500);
        pool.addPosition(low * 1e18, high * 1e18, size, size * 2_500);
    }

    function swap(bool down, uint256 amount) external {
        amount = bound(amount, 1, down ? 1e21 : 1e24);
        (down ? t0 : t1).mint(address(this), amount);
        pool.swap(down, amount, 0);
    }

    function remove(uint256 id) external {
        pool.removePosition(id % (pool.positionCount() + 1));
    }
}

contract RangeInvariants is Test {
    RangePool pool;

    function setUp() public {
        pool = new RangePool(new Token("A", "A"), new Token("B", "B"), 30, 2_500e18);
        targetContract(address(new RangeHandler(pool)));
    }

    /// Everything the positions are owed, at the current price, is in the pool.
    function invariant_PositionsAreBacked() public view {
        uint256 owed0;
        uint256 owed1;
        for (uint256 i; i < pool.positionCount(); i++) {
            (uint256 a0, uint256 a1) = pool.amountsOf(i);
            owed0 += a0 + pool.position(i).fees0;
            owed1 += a1 + pool.position(i).fees1;
        }
        assertGe(pool.token0().balanceOf(address(pool)), owed0);
        assertGe(pool.token1().balanceOf(address(pool)), owed1);
    }
}

contract StableTest is Test {
    Token a;
    Token b;
    StableSwap pool;

    function setUp() public {
        a = new Token("Dai", "DAI");
        b = new Token("USD Coin", "USDC");
        pool = _pool(100);
    }

    function _pool(uint256 amp) internal returns (StableSwap p) {
        p = new StableSwap(a, b, amp, 0);
        a.mint(address(this), 2_000_000 ether);
        b.mint(address(this), 2_000_000 ether);
        a.approve(address(p), type(uint256).max);
        b.approve(address(p), type(uint256).max);
        p.addLiquidity(1_000_000 ether, 1_000_000 ether);
    }

    /// Both sides of 4A(x+y) + D = 4AD + D^3/(4xy), in whole units.
    function _sides(uint256 x, uint256 y, uint256 d, uint256 amp) internal pure returns (uint256 l, uint256 r) {
        l = 4 * amp * (x + y) + d;
        r = 4 * amp * d + (((d * d) / (4 * x)) * d) / y;
    }

    function test_BalancedDIsTheSum() public view {
        assertEq(pool.invariantD(1_000_000 ether, 1_000_000 ether), 2_000_000 ether);
    }

    function testFuzz_DSolvesTheInvariant(uint256 x, uint256 y) public view {
        x = bound(x, 1e21, 1e27);
        y = bound(y, x / 100, x * 100);
        (uint256 l, uint256 r) = _sides(x, y, pool.invariantD(x, y), 100);
        assertApproxEqRel(l, r, 1e9);
    }

    function testFuzz_SwapStaysOnTheCurve(uint256 amount) public {
        amount = bound(amount, 1 ether, 900_000 ether);
        uint256 d = pool.invariantD(pool.reserve0(), pool.reserve1());
        pool.swap(true, amount, 0);
        assertApproxEqAbs(pool.invariantD(pool.reserve0(), pool.reserve1()), d, 1e6);
        assertGe(pool.invariantD(pool.reserve0(), pool.reserve1()), d);
    }

    function test_FlatterThanConstantProduct() public {
        Amm amm = new Amm(a, b, 0);
        a.approve(address(amm), type(uint256).max);
        b.approve(address(amm), type(uint256).max);
        a.mint(address(this), 1_000_000 ether);
        b.mint(address(this), 1_000_000 ether);
        amm.addLiquidity(1_000_000 ether, 1_000_000 ether);
        uint256 flat = pool.quote(true, 100_000 ether);
        // x*y=k: 100,000 * 1,000,000 / 1,100,000 = 90,909.09
        assertEq(amm.quote(true, 100_000 ether), uint256(100_000 ether) * 1_000_000 / 1_100_000);
        assertGt(flat, 99_900 ether);
        assertLt(flat, 100_000 ether);
        // A larger A is flatter, and a small one drifts towards x*y=k.
        assertGt(_pool(1_000).quote(true, 100_000 ether), flat);
        assertLt(_pool(1).quote(true, 100_000 ether), 97_000 ether);
    }

    function testFuzz_RoundTripNeverProfits(uint256 amount) public {
        amount = bound(amount, 1, 900_000 ether);
        uint256 out = pool.swap(true, amount, 0);
        if (out > 0) assertLe(pool.swap(false, out, 0), amount);
    }

    function test_ProportionalLiquidityReturnsWhatItPut() public {
        pool.swap(true, 300_000 ether, 0);
        uint256 a0 = a.balanceOf(address(this));
        uint256 b0 = b.balanceOf(address(this));
        uint256 shares = pool.addLiquidity(10_000 ether, 0);
        pool.removeLiquidity(shares);
        assertApproxEqAbs(a.balanceOf(address(this)), a0, 1e6);
        assertLe(a.balanceOf(address(this)), a0);
        assertLe(b.balanceOf(address(this)), b0);
    }
}
