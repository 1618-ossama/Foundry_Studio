// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {YieldVault, YieldVaultGuarded} from "../src/YieldVault.sol";

contract VaultTest is Test {
    Token usd;
    address attacker = makeAddr("attacker");
    address victim = makeAddr("victim");

    function setUp() public {
        usd = new Token("Dollar", "USD");
    }

    function _deposit(YieldVault v, address who, uint256 amount) internal returns (uint256 shares) {
        usd.mint(who, amount);
        vm.startPrank(who);
        usd.approve(address(v), amount);
        shares = v.deposit(amount, who);
        vm.stopPrank();
    }

    function _donate(YieldVault v, uint256 amount) internal {
        usd.mint(address(v), amount);
    }

    function _redeemAll(YieldVault v, address who) internal returns (uint256) {
        uint256 shares = v.balanceOf(who);
        vm.prank(who);
        return v.redeem(shares, who);
    }

    function test_YieldRaisesTheSharePrice() public {
        YieldVault v = new YieldVault(usd);
        assertEq(_deposit(v, victim, 1_000 ether), 1_000 ether);
        _donate(v, 100 ether);
        assertEq(v.sharePrice(), 1.1 ether);
        // 550 USD buys 500 shares at 1.1.
        assertEq(_deposit(v, attacker, 550 ether), 500 ether);
        _donate(v, 165 ether); // +10% again: 1.21
        assertEq(_redeemAll(v, victim), 1_210 ether);
        assertEq(_redeemAll(v, attacker), 605 ether);
    }

    function test_InflationAttackTakesTheDeposit() public {
        YieldVault v = new YieldVault(usd);
        _deposit(v, attacker, 1);
        _donate(v, 10_000 ether);
        assertEq(_deposit(v, victim, 10_000 ether), 0, "rounded to no shares");
        assertEq(_redeemAll(v, attacker), 20_000 ether + 1);
    }

    function test_InflationAttackWithOneShareLeft() public {
        YieldVault v = new YieldVault(usd);
        _deposit(v, attacker, 1);
        _donate(v, 5_000 ether);
        assertEq(_deposit(v, victim, 10_000 ether), 1);
        // Two shares split 15,000: the attacker gains 2,500 and the victim loses it.
        assertEq(_redeemAll(v, attacker), 7_500 ether);
        assertEq(_redeemAll(v, victim), 7_500 ether + 1);
    }

    function test_VirtualSharesMakeTheAttackLose() public {
        YieldVaultGuarded v = new YieldVaultGuarded(usd, 3);
        assertEq(_deposit(v, attacker, 1), 1_000);
        _donate(v, 10_000 ether);
        uint256 got = _deposit(v, victim, 10_000 ether);
        // floor(10,000e18 * (1000 + 1000) / (1 + 10,000e18 + 1))
        assertEq(got, (uint256(10_000 ether) * 2_000) / (10_000 ether + 2));
        assertEq(got, 1_999);
        // 1,000 of 3,999 shares (1,000 of them virtual): the attacker gets back about half of what
        // they donated. The victim is left with 1,999 of the remaining 2,999.
        uint256 assets = 20_000 ether + 1;
        uint256 attackerGets = (1_000 * (assets + 1)) / 3_999;
        assertEq(_redeemAll(v, attacker), attackerGets);
        assertEq(_redeemAll(v, victim), (1_999 * (assets - attackerGets + 1)) / 2_999);
        assertApproxEqAbs(v.asset().balanceOf(victim), 10_000 ether, 3 ether);
    }

    function testFuzz_GuardedAttackNeverProfits(uint256 first, uint256 donation, uint256 amount, uint8 offset) public {
        first = bound(first, 1, 1e24);
        donation = bound(donation, 0, 1e24);
        amount = bound(amount, 1, 1e24);
        YieldVault v = new YieldVaultGuarded(usd, uint8(bound(offset, 0, 9)));
        _deposit(v, attacker, first);
        _donate(v, donation);
        _deposit(v, victim, amount);
        assertLe(_redeemAll(v, attacker), first + donation);
    }

    function testFuzz_DepositThenRedeemNeverGains(uint256 other, uint256 yield, uint256 amount) public {
        YieldVault v = new YieldVault(usd);
        _deposit(v, victim, bound(other, 1, 1e24));
        _donate(v, bound(yield, 0, 1e24));
        amount = bound(amount, 1, 1e24);
        _deposit(v, attacker, amount);
        assertLe(_redeemAll(v, attacker), amount);
    }
}

contract VaultHandler is Test {
    YieldVault public immutable vault;
    Token immutable usd;
    address[3] public holders = [address(0xA1), address(0xB2), address(0xC3)];
    uint256 public lastPrice;
    bool public priceFell;

    constructor(YieldVault v) {
        vault = v;
        usd = v.asset();
        for (uint256 i; i < 3; i++) {
            vm.prank(holders[i]);
            usd.approve(address(v), type(uint256).max);
        }
    }

    function deposit(uint256 who, uint256 amount) external {
        address a = holders[who % 3];
        amount = bound(amount, 1, 1e24);
        usd.mint(a, amount);
        vm.prank(a);
        vault.deposit(amount, a);
        _watch();
    }

    function redeem(uint256 who, uint256 shares) external {
        address a = holders[who % 3];
        shares = bound(shares, 0, vault.balanceOf(a));
        vm.prank(a);
        vault.redeem(shares, a);
        _watch();
    }

    function yield(uint256 amount) external {
        usd.mint(address(vault), bound(amount, 0, 1e22));
        _watch();
    }

    /// While anyone holds shares, rounding and yield can only move the price up.
    function _watch() internal {
        uint256 price = vault.totalSupply() == 0 ? 0 : vault.sharePrice();
        if (price != 0 && price < lastPrice) priceFell = true;
        lastPrice = price;
    }
}

contract VaultInvariants is Test {
    VaultHandler handler;

    function setUp() public {
        handler = new VaultHandler(new YieldVaultGuarded(new Token("Dollar", "USD"), 3));
        targetContract(address(handler));
    }

    function invariant_AllSharesAreBacked() public view {
        YieldVault v = handler.vault();
        uint256 owed;
        uint256 shares;
        for (uint256 i; i < 3; i++) {
            shares += v.balanceOf(handler.holders(i));
            owed += v.convertToAssets(v.balanceOf(handler.holders(i)));
        }
        assertEq(shares, v.totalSupply());
        assertLe(owed, v.totalAssets());
    }

    function invariant_SharePriceNeverFalls() public view {
        assertFalse(handler.priceFell());
    }
}
