// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Layout} from "../src/Layout.sol";
import {ISum, SumNaive, SumCached, SumUnchecked} from "../src/GasPatterns.sol";
import {Logic, Proxy} from "../src/Delegate.sol";

contract LayoutTest is Test {
    function test_PackedSlot() public {
        Layout l = new Layout();
        uint256 slot0 = uint256(vm.load(address(l), 0));
        assertEq(uint128(slot0), 1);
        assertEq(uint64(slot0 >> 128), 2);
        assertEq(uint8(slot0 >> 192), 1);
    }

    function testFuzz_MappingSlot(address who, uint256 value) public {
        Layout l = new Layout();
        l.setBalance(who, value);
        assertEq(uint256(vm.load(address(l), keccak256(abi.encode(who, 3)))), value);
    }
}

contract GasPatternsTest is Test {
    function _values() internal pure returns (uint256[] memory v) {
        v = new uint256[](20);
        for (uint256 i; i < v.length; i++) v[i] = i + 1;
    }

    function _check(ISum sum) internal {
        sum.add(_values());
        assertEq(sum.total(), 210);
    }

    function test_Naive() public {
        _check(new SumNaive());
    }

    function test_Cached() public {
        _check(new SumCached());
    }

    function test_Unchecked() public {
        _check(new SumUnchecked());
    }
}

contract DelegateTest is Test {
    function test_DelegatecallWritesCallerStorage() public {
        Logic logic = new Logic();
        Proxy proxy = new Proxy();
        proxy.viaDelegatecall(address(logic), 7);
        assertEq(proxy.number(), 7);
        assertEq(proxy.lastCaller(), address(this));
        assertEq(logic.number(), 0);
        proxy.viaCall(logic, 9);
        assertEq(logic.number(), 9);
        assertEq(logic.lastCaller(), address(proxy));
    }
}
