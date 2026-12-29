// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {GrantFund} from "../src/GrantFund.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    GrantFund internal research;
    GrantFund internal events;
    address internal attacker = makeAddr("attacker");

    /// The voucher the manager signed for you: `voucherAmount`, from the research fund.
    uint256 internal constant voucherAmount = 1 ether;
    bytes internal voucher;

    function setUp() public {
        // Another key in every run, so that it cannot be worked out.
        uint256 managerKey = vm.randomUint(1, type(uint128).max);
        address manager = vm.addr(managerKey);
        research = new GrantFund(manager);
        events = new GrantFund(manager);
        vm.deal(address(research), 10 ether);
        vm.deal(address(events), 10 ether);

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(managerKey, research.voucherHash(attacker, voucherAmount));
        voucher = abi.encodePacked(r, s, v);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertGt(attacker.balance, voucherAmount, "the attacker has no more than the manager granted");
        assertLt(address(research).balance + address(events).balance, 19 ether, "the funds have not paid too much");
    }
}
