// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Vault} from "../src/Vault.sol";

contract FunctionTest is Test {
    Token token;
    Vault vault;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    // Room for a fix that keeps a little back.
    uint256 constant CLOSE = 0.001e18;

    function setUp() public {
        token = new Token("Coin");
        vault = new Vault(token);
        address[3] memory users = [alice, bob, carol];
        for (uint256 n; n < 3; n++) {
            token.mint(users[n], 1_000e18);
            vm.prank(users[n]);
            token.approve(address(vault), type(uint256).max);
        }
    }

    function deposit(address who, uint256 assets) internal returns (uint256 shares) {
        vm.prank(who);
        shares = vault.deposit(assets);
        assertEq(vault.balanceOf(who), shares);
    }

    function redeemAll(address who) internal {
        uint256 shares = vault.balanceOf(who);
        vm.prank(who);
        vault.redeem(shares);
    }

    function reward(uint256 amount) internal {
        token.mint(address(this), amount);
        token.transfer(address(vault), amount);
    }

    function test_ADepositComesBack() public {
        deposit(alice, 100e18);
        assertApproxEqRel(vault.totalAssets(), 100e18, CLOSE);
        redeemAll(alice);
        assertApproxEqRel(token.balanceOf(alice), 1_000e18, CLOSE);
        assertEq(vault.balanceOf(alice), 0);
    }

    function test_RewardsAreSharedInProportion() public {
        deposit(alice, 100e18);
        deposit(bob, 300e18);
        reward(40e18);
        redeemAll(alice);
        redeemAll(bob);
        assertApproxEqRel(token.balanceOf(alice), 1_010e18, CLOSE);
        assertApproxEqRel(token.balanceOf(bob), 1_030e18, CLOSE);
    }

    function test_ALaterDepositorGetsNoEarlierReward() public {
        deposit(alice, 100e18);
        reward(100e18);
        deposit(bob, 100e18);
        redeemAll(bob);
        assertApproxEqRel(token.balanceOf(bob), 1_000e18, CLOSE);
        redeemAll(alice);
        assertApproxEqRel(token.balanceOf(alice), 1_100e18, CLOSE);
    }

    function test_PartOfTheSharesCanBeRedeemed() public {
        uint256 shares = deposit(alice, 100e18);
        vm.prank(alice);
        vault.redeem(shares / 4);
        assertApproxEqRel(token.balanceOf(alice), 925e18, CLOSE);
        redeemAll(alice);
        assertApproxEqRel(token.balanceOf(alice), 1_000e18, CLOSE);
    }

    function test_SmallAndLargeDepositsBothWork() public {
        deposit(alice, 1e15);
        deposit(bob, 1_000e18);
        deposit(carol, 1e15);
        redeemAll(carol);
        assertApproxEqRel(token.balanceOf(carol), 1_000e18, CLOSE);
    }

    function test_TheVaultCanBeUsedAgainAfterEveryoneLeft() public {
        deposit(alice, 100e18);
        redeemAll(alice);
        deposit(bob, 50e18);
        redeemAll(bob);
        assertApproxEqRel(token.balanceOf(bob), 1_000e18, CLOSE);
    }

    function test_NobodyRedeemsMoreThanTheyHold() public {
        uint256 shares = deposit(alice, 100e18);
        deposit(bob, 100e18);
        vm.prank(alice);
        vm.expectRevert();
        vault.redeem(shares + 1);
        vm.prank(carol);
        vm.expectRevert();
        vault.redeem(1);
    }
}
