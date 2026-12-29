// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Vault} from "../src/Vault.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contracts, so changing them here changes nothing.
///
/// The order of events:
///   1. `prepare()`  runs as the attacker.
///   2. Bob deposits 10,000 tokens.
///   3. `exploit()`  runs as the attacker.
abstract contract Scenario is Test {
    Token internal token;
    Vault internal vault;
    address internal attacker = makeAddr("attacker");
    address internal bob = makeAddr("bob");

    function setUp() public {
        token = new Token("Coin");
        vault = new Vault(token);
        token.mint(attacker, 10_000e18);
        token.mint(bob, 10_000e18);
    }

    /// Runs as the attacker, before Bob's deposit.
    function prepare() internal virtual {}

    /// Runs as the attacker, after Bob's deposit.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        prepare();
        vm.stopPrank();

        uint256 bobShares = bobDeposits();

        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();

        assertGe(token.balanceOf(attacker), 12_000e18, "you do not have 12,000 tokens yet");
        // Bob takes out what is left for him.
        if (bobShares != 0) {
            vm.prank(bob);
            vault.redeem(bobShares);
        }
        assertLt(token.balanceOf(bob), 9_000e18, "Bob has not lost enough");
    }

    /// If the vault refuses the deposit, Bob keeps his tokens.
    function bobDeposits() private returns (uint256 shares) {
        vm.startPrank(bob);
        token.approve(address(vault), 10_000e18);
        try vault.deposit(10_000e18) returns (uint256 got) {
            shares = got;
        } catch {}
        vm.stopPrank();
    }
}
