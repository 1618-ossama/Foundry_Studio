// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Bridge, BridgeMinter, BridgeVault, Message} from "../src/Bridge.sol";
import {Token} from "../src/Token.sol";

/// @dev Both chains live in one EVM here; `vm.chainId` says which one a call happens on.
contract BridgeTest is Test {
    uint256 constant A = 31338;
    uint256 constant B = 31339;

    Token coin;
    Token wrapped;
    BridgeVault vault;
    BridgeMinter minter;
    address alice = address(0xA11CE);
    uint256[3] keys;

    function setUp() public {
        address[] memory validators = new address[](3);
        for (uint256 i; i < 3; i++) {
            (validators[i], keys[i]) = makeAddrAndKey(string.concat("validator", vm.toString(i)));
        }
        coin = new Token("COIN", address(this));
        coin.mint(alice, 1000);
        vm.chainId(A);
        vault = new BridgeVault(coin, validators, 2);
        vm.chainId(B);
        minter = new BridgeMinter(validators, 2);
        wrapped = minter.token();
        vault.connect(B, address(minter));
        minter.connect(A, address(vault));
    }

    function _lock(uint256 amount) internal returns (Message memory m) {
        vm.chainId(A);
        m = Message(A, address(vault), B, address(minter), vault.sent(), alice, amount);
        vm.startPrank(alice);
        coin.approve(address(vault), amount);
        assertEq(vault.lock(alice, amount), vault.idOf(m));
        vm.stopPrank();
        vm.chainId(B);
    }

    function _sign(uint256 key, bytes32 id) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", id)));
        return abi.encodePacked(r, s, v);
    }

    /// Two signatures, lower signer first.
    function _two(uint256 x, uint256 y, Message memory m) internal view returns (bytes[] memory sigs) {
        bytes32 id = minter.idOf(m);
        if (vm.addr(x) > vm.addr(y)) (x, y) = (y, x);
        sigs = new bytes[](2);
        sigs[0] = _sign(x, id);
        sigs[1] = _sign(y, id);
    }

    function test_LockMintBurnRelease() public {
        Message memory m = _lock(100);
        minter.deliver(m, _two(keys[0], keys[1], m));
        assertEq(wrapped.balanceOf(alice), 100);
        assertEq(coin.balanceOf(address(vault)), 100);

        Message memory back = Message(B, address(minter), A, address(vault), minter.sent(), alice, 40);
        vm.prank(alice);
        minter.burn(alice, 40);
        vm.chainId(A);
        vault.deliver(back, _two(keys[1], keys[2], back));
        assertEq(coin.balanceOf(alice), 940);
        assertEq(wrapped.totalSupply(), coin.balanceOf(address(vault)));
    }

    function test_ReplayIsRejected() public {
        Message memory m = _lock(100);
        bytes[] memory sigs = _two(keys[0], keys[1], m);
        minter.deliver(m, sigs);
        vm.expectRevert(abi.encodeWithSelector(Bridge.AlreadyProcessed.selector, minter.idOf(m)));
        minter.deliver(m, sigs);
    }

    function test_WithoutTheReplayCheckOneLockMintsTwice() public {
        Message memory m = _lock(100);
        bytes[] memory sigs = _two(keys[0], keys[1], m);
        minter.setChecks(false, true);
        minter.deliver(m, sigs);
        minter.deliver(m, sigs);
        assertEq(wrapped.totalSupply(), 200);
        assertEq(coin.balanceOf(address(vault)), 100);
    }

    function test_AlteredAmountIsRejected() public {
        Message memory m = _lock(100);
        bytes[] memory sigs = _two(keys[0], keys[1], m);
        m.amount = 1000;
        // The signatures now recover to strangers, in whatever order those happen to sort.
        vm.expectRevert();
        minter.deliver(m, sigs);
        assertEq(wrapped.totalSupply(), 0);
    }

    function test_OneSignerIsNotEnough() public {
        Message memory m = _lock(100);
        bytes[] memory one = new bytes[](1);
        one[0] = _sign(keys[0], minter.idOf(m));
        vm.expectRevert(abi.encodeWithSelector(Bridge.NotEnoughSignatures.selector, 1, 2));
        minter.deliver(m, one);

        bytes[] memory twice = new bytes[](2);
        (twice[0], twice[1]) = (one[0], one[0]);
        vm.expectRevert(Bridge.BadSignature.selector);
        minter.deliver(m, twice);
    }

    function test_WithoutSignaturesTheRelayerMintsWhatItLikes() public {
        Message memory invented = Message(A, address(vault), B, address(minter), 7, address(this), 5000);
        vm.chainId(B);
        vm.expectRevert(abi.encodeWithSelector(Bridge.NotEnoughSignatures.selector, 0, 2));
        minter.deliver(invented, new bytes[](0));
        minter.setChecks(true, false);
        minter.deliver(invented, new bytes[](0));
        assertEq(wrapped.totalSupply(), 5000);
        assertEq(coin.balanceOf(address(vault)), 0);
    }

    function test_MessagesAreBoundToChainAndBridge() public {
        Message memory m = _lock(100);
        bytes[] memory sigs = _two(keys[0], keys[1], m);
        vm.chainId(A);
        vm.expectRevert(Bridge.NotForThisBridge.selector);
        minter.deliver(m, sigs);
        vm.chainId(B);
        m.fromBridge = address(0xBAD);
        vm.expectRevert(Bridge.UnknownSource.selector);
        minter.deliver(m, sigs);
    }

    /// The destination sees signatures, not the source chain. If the lock is reorged away after the
    /// validators signed, nothing here can tell: waiting for confirmations is their job.
    function test_TheContractCannotSeeAReorg() public {
        uint256 before = vm.snapshotState();
        Message memory m = _lock(100);
        bytes[] memory sigs = _two(keys[0], keys[1], m);
        vm.revertToState(before);
        vm.chainId(B);
        minter.deliver(m, sigs);
        assertEq(wrapped.totalSupply(), 100);
        assertEq(coin.balanceOf(address(vault)), 0);
    }

    function testFuzz_SupplyIsBacked(uint96 first, uint96 second) public {
        uint256 x = bound(first, 1, 500);
        uint256 y = bound(second, 1, 500);
        Message memory m = _lock(x);
        minter.deliver(m, _two(keys[0], keys[1], m));
        Message memory n = _lock(y);
        minter.deliver(n, _two(keys[2], keys[1], n));
        assertEq(wrapped.totalSupply(), coin.balanceOf(address(vault)));
    }
}
