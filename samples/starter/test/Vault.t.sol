// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Vault} from "../src/Vault.sol";

contract VaultTest is Test {
    Vault vault;
    address alice = makeAddr("alice");

    function setUp() public {
        vault = new Vault();
        vm.deal(alice, 100 ether);
    }

    function test_DepositUpdatesBalance() public {
        vm.expectEmit(address(vault));
        emit Vault.Deposited(alice, 1 ether);
        vm.prank(alice);
        vault.deposit{value: 1 ether}();
        assertEq(vault.balanceOf(alice), 1 ether);
        assertEq(address(vault).balance, 1 ether);
    }

    function test_RevertWhen_WithdrawingTooMuch() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Vault.InsufficientBalance.selector, 0, 1));
        vault.withdraw(1);
    }

    function testFuzz_DepositThenWithdraw(uint96 deposited, uint96 withdrawn) public {
        vm.deal(alice, deposited);
        withdrawn = uint96(bound(withdrawn, 0, deposited));
        vm.startPrank(alice);
        vault.deposit{value: deposited}();
        vault.withdraw(withdrawn);
        vm.stopPrank();
        assertEq(vault.balanceOf(alice), uint256(deposited) - withdrawn);
        assertEq(alice.balance, withdrawn);
    }
}

/// @dev Drives the vault with bounded random calls so invariant runs explore valid states.
contract VaultHandler is Test {
    Vault public immutable vault;

    constructor(Vault v) {
        vault = v;
    }

    function deposit(uint256 seed, uint96 amount) external {
        address who = _actor(seed);
        vm.deal(who, amount);
        vm.prank(who);
        vault.deposit{value: amount}();
    }

    function withdraw(uint256 seed, uint256 amount) external {
        address who = _actor(seed);
        amount = bound(amount, 0, vault.balanceOf(who));
        vm.prank(who);
        vault.withdraw(amount);
    }

    function _actor(uint256 seed) internal pure returns (address) {
        return address(uint160(0x1000 + seed % 5));
    }
}

contract VaultInvariants is Test {
    Vault vault;

    function setUp() public {
        vault = new Vault();
        targetContract(address(new VaultHandler(vault)));
    }

    /// The vault can always pay out everything it owes.
    function invariant_Solvent() public view {
        assertGe(address(vault).balance, vault.totalDeposits());
    }
}
