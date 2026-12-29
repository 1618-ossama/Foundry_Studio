// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Scenario} from "./Scenario.sol";

/// Starts with a large deposit and takes all of it but one share out again.
contract ShrinkToOneShare is Scenario {
    function prepare() internal override {
        token.approve(address(vault), 1e18);
        uint256 shares = vault.deposit(1e18);
        vault.redeem(shares - 1);
        token.transfer(address(vault), 5_000e18);
    }

    function exploit() internal override {
        vault.redeem(vault.balanceOf(attacker));
    }
}
