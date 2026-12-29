// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Vault} from "../src/Vault.sol";

/// @dev Properties for symbolic testing, which looks for an input that breaks them among all there
/// are. A normal `forge test` skips functions that start with `check_`.
contract VaultProperties is Test {
    Vault vault;
    address alice = address(0xA11CE);

    function setUp() public {
        vault = new Vault();
        vm.deal(alice, type(uint128).max);
    }

    /// A deposit is credited in full, whatever the amount.
    function check_DepositIsCredited(uint128 amount) public {
        vm.prank(alice);
        vault.deposit{value: amount}();
        assertEq(vault.balanceOf(alice), amount);
        assertEq(vault.totalDeposits(), amount);
    }

    /// Nobody can withdraw more than they put in.
    function check_CannotOverdraw(uint128 deposited, uint256 withdrawn) public {
        vm.assume(withdrawn > deposited);
        vm.startPrank(alice);
        vault.deposit{value: deposited}();
        (bool ok,) = address(vault).call(abi.encodeCall(Vault.withdraw, (withdrawn)));
        assertFalse(ok);
    }
}
