// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Riddle} from "../src/Riddle.sol";

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contract, so changing them here changes nothing.
abstract contract Scenario is Test {
    Riddle internal riddle;
    address internal attacker = makeAddr("attacker");
    address internal alice = makeAddr("alice");

    /// The data of Alice's call to `riddle`, sent but not yet mined. Everybody can read it.
    bytes internal pendingClaim;

    function setUp() public {
        vm.roll(1000);
        // Only the hash is public. The answer is Alice's to know until she claims.
        string memory answer = "a shadow at noon";
        bytes32 salt = keccak256("alice's salt");
        riddle = new Riddle{value: 10 ether}(keccak256(bytes(answer)));

        vm.startPrank(alice, alice);
        riddle.commit(riddle.seal(answer, salt));
        vm.stopPrank();
        vm.roll(1005);
        pendingClaim = abi.encodeCall(Riddle.claim, (answer, salt));
    }

    /// Runs as the attacker, before Alice's claim is mined.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        assertEq(vm.getBlockNumber(), 1005, "Alice's claim is in block 1005: no blocks can pass before it");

        // Now Alice's claim is mined. It may well fail.
        vm.prank(alice, alice);
        (bool claimed,) = address(riddle).call(pendingClaim);
        claimed;
        assertGe(attacker.balance, 10 ether, "the attacker does not have the reward");
    }
}
