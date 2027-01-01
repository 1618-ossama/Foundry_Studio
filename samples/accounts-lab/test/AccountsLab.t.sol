// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Call, SmartAccount, Board} from "../src/Account.sol";
import {Op, MiniEntryPoint, Paymaster} from "../src/EntryPoint.sol";
import {Batcher, OpenWallet, Sweeper} from "../src/Delegates.sol";
import {Leaf, L2Tx, SmallRollup} from "../src/Rollup.sol";

function sig(uint8 v, bytes32 r, bytes32 s) pure returns (bytes memory) {
    return abi.encodePacked(r, s, v);
}

contract AccountTest is Test {
    uint256 constant OWNER = 0xA11CE;
    uint256 constant SECOND = 0x5EC0;
    SmartAccount account;
    MiniEntryPoint entry = new MiniEntryPoint();

    function setUp() public {
        account = new SmartAccount{value: 10 ether}(vm.addr(OWNER), vm.addr(SECOND), 1 ether, address(entry));
    }

    function _send(uint256 key, Call[] memory calls) internal {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, account.digest(calls));
        account.execute(calls, sig(v, r, s));
    }

    function _pay(address to, uint256 value) internal pure returns (Call[] memory calls) {
        calls = new Call[](1);
        calls[0] = Call(to, value, "");
    }

    function test_BatchSignedByOwner() public {
        Call[] memory calls = new Call[](2);
        calls[0] = Call(address(1111), 1 ether, "");
        calls[1] = Call(address(2222), 2 ether, "");
        _send(OWNER, calls);
        assertEq(address(1111).balance + address(2222).balance, 3 ether);
        assertEq(account.nonce(), 1);
    }

    function test_SignatureWorksOnce() public {
        Call[] memory calls = _pay(address(1111), 1 ether);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER, account.digest(calls));
        account.execute(calls, sig(v, r, s));
        vm.expectRevert(SmartAccount.BadSignature.selector);
        account.execute(calls, sig(v, r, s));
    }

    function test_DailyLimit() public {
        _send(SECOND, _pay(address(1111), 0.4 ether));
        _send(SECOND, _pay(address(1111), 0.4 ether));
        Call[] memory third = _pay(address(1111), 0.4 ether);
        vm.expectRevert(abi.encodeWithSelector(SmartAccount.OverDailyLimit.selector, 0.2 ether));
        this.sendSecond(third);
        vm.warp(block.timestamp + 1 days);
        _send(SECOND, third);
        assertEq(address(1111).balance, 1.2 ether);
    }

    function sendSecond(Call[] memory calls) external {
        _send(SECOND, calls);
    }

    function test_SecondKeyCannotCall() public {
        Board board = new Board();
        Call[] memory calls = new Call[](1);
        calls[0] = Call(address(board), 0, abi.encodeCall(Board.poke, ()));
        vm.expectRevert(SmartAccount.SecondKeyCanOnlySendEther.selector);
        this.sendSecond(calls);
    }

    function test_RunOnlyFromEntryPoint() public {
        vm.expectRevert(SmartAccount.OnlyEntryPoint.selector);
        account.run(_pay(address(1111), 1));
    }
}

contract EntryPointTest is Test {
    uint256 constant OWNER = 0xA11CE;
    MiniEntryPoint entry = new MiniEntryPoint();
    Paymaster paymaster = new Paymaster();
    Board board = new Board();
    SmartAccount account;
    address payable bundler = payable(address(0xB0B));

    function setUp() public {
        account = new SmartAccount(vm.addr(OWNER), address(0), 0, address(entry));
        entry.depositFor{value: 1 ether}(address(paymaster));
        paymaster.allow(address(account));
        vm.txGasPrice(1 gwei);
    }

    function _op(uint256 key, uint256 value) internal view returns (Op[] memory ops) {
        Call[] memory calls = new Call[](1);
        calls[0] = Call(address(board), value, abi.encodeCall(Board.poke, ()));
        ops = new Op[](1);
        ops[0] = Op(address(account), entry.nonces(address(account)), abi.encodeCall(SmartAccount.run, (calls)), 600_000, 0.01 ether, address(paymaster), "");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, this.hashOf(ops[0]));
        ops[0].signature = sig(v, r, s);
    }

    function hashOf(Op calldata op) external view returns (bytes32) {
        return entry.hashOf(op);
    }

    function test_PaymasterPays() public {
        entry.handleOps(_op(OWNER, 0), bundler);
        assertEq(board.lastCaller(), address(account));
        assertGt(bundler.balance, 0);
        assertEq(entry.deposits(address(paymaster)), 1 ether - bundler.balance);
    }

    function test_FailedExecutionStillPays() public {
        entry.handleOps(_op(OWNER, 1 ether), bundler);
        assertEq(board.pokes(), 0);
        assertGt(bundler.balance, 0);
        assertEq(entry.nonces(address(account)), 1);
    }

    function test_FailedValidationPaysNothing() public {
        Op[] memory ops = _op(OWNER + 1, 0);
        vm.expectRevert(abi.encodeWithSelector(MiniEntryPoint.FailedOp.selector, 0, "signature refused"));
        entry.handleOps(ops, bundler);
    }

    function test_ReplayRefused() public {
        Op[] memory ops = _op(OWNER, 0);
        entry.handleOps(ops, bundler);
        vm.expectRevert(abi.encodeWithSelector(MiniEntryPoint.FailedOp.selector, 0, "wrong nonce"));
        entry.handleOps(ops, bundler);
    }
}

contract DelegationTest is Test {
    uint256 constant USER = 0xA11CE;

    function test_Batch() public {
        address user = vm.addr(USER);
        vm.deal(user, 3 ether);
        vm.signAndAttachDelegation(address(new Batcher()), USER);
        Call[] memory calls = new Call[](2);
        calls[0] = Call(address(1111), 1 ether, "");
        calls[1] = Call(address(2222), 1 ether, "");
        vm.prank(user);
        Batcher(payable(user)).execute(calls);
        assertEq(user.code.length, 23);
        assertEq(user.balance, 1 ether);
        vm.expectRevert(Batcher.OnlyMyself.selector);
        Batcher(payable(user)).execute(calls);
    }

    function test_AnybodyInitialises() public {
        address user = vm.addr(USER);
        vm.deal(user, 1 ether);
        vm.signAndAttachDelegation(address(new OpenWallet()), USER);
        address thief = address(0x7417F);
        vm.startPrank(thief);
        OpenWallet(payable(user)).init(thief);
        OpenWallet(payable(user)).withdraw(payable(thief));
        assertEq(thief.balance, 1 ether);
    }

    function test_Sweeper() public {
        address user = vm.addr(USER);
        address payable thief = payable(address(0x7417F));
        vm.signAndAttachDelegation(address(new Sweeper(thief)), USER);
        (bool ok,) = user.call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(user.balance, 0);
        assertEq(thief.balance, 1 ether);
    }
}

contract RollupTest is Test {
    SmallRollup rollup;
    Leaf[4] leaves;

    function setUp() public {
        rollup = new SmallRollup{value: 1 ether}();
        uint256[4] memory amounts = [uint256(5 ether), 3 ether, 2 ether, 0];
        for (uint256 i; i < 4; i++) {
            leaves[i] = Leaf(vm.addr(i + 1), amounts[i], 0, 0);
            rollup.join{value: amounts[i]}(leaves[i].owner);
        }
    }

    function _node(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return keccak256(abi.encode(a, b));
    }

    function _hash(uint256 i) internal view returns (bytes32) {
        return rollup.leafHash(leaves[i]);
    }

    function _root() internal view returns (bytes32) {
        return _node(_node(_hash(0), _hash(1)), _node(_hash(2), _hash(3)));
    }

    function _proof(uint256 i) internal view returns (bytes32[2] memory p) {
        uint256 other = i < 2 ? 2 : 0;
        p = [_hash(i ^ 1), _node(_hash(other), _hash(other + 1))];
    }

    function _tx(uint8 from, uint8 to, uint256 amount) internal view returns (L2Tx memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(uint256(from) + 1, rollup.txHash(from, to, amount, leaves[from].nonce));
        return L2Tx(from, to, amount, sig(v, r, s));
    }

    function _one(L2Tx memory t, bytes32 root) internal pure returns (L2Tx[] memory txs, bytes32[] memory roots) {
        txs = new L2Tx[](1);
        roots = new bytes32[](1);
        (txs[0], roots[0]) = (t, root);
    }

    function test_GenesisRoot() public view {
        assertEq(rollup.genesisRoot(), _root());
    }

    function test_HonestBatchCannotBeChallengedAndWithdraws() public {
        L2Tx memory t = _tx(1, 1, 1 ether);
        Leaf memory before = leaves[1];
        bytes32[2] memory proof = _proof(1);
        leaves[1] = Leaf(before.owner, 2 ether, 1 ether, 1);
        (L2Tx[] memory txs, bytes32[] memory roots) = _one(t, _root());
        rollup.postBatch(txs, roots);
        vm.expectRevert("the root is correct");
        rollup.challenge(0, txs, roots, 0, before, proof, before, proof);
        vm.expectRevert("not in the final root");
        rollup.withdraw(1, leaves[1], proof);
        vm.warp(block.timestamp + 1 days);
        rollup.withdraw(1, leaves[1], proof);
        assertEq(leaves[1].owner.balance, 1 ether);
        vm.expectRevert("nothing to withdraw");
        rollup.withdraw(1, leaves[1], proof);
    }

    function test_FalseRootIsRemoved() public {
        L2Tx memory t = _tx(0, 1, 1 ether);
        Leaf memory from = leaves[0];
        bytes32[2] memory fromProof = _proof(0);
        leaves[0] = Leaf(from.owner, 4 ether, 0, 1);
        Leaf memory to = leaves[1];
        bytes32[2] memory toProof = _proof(1);
        leaves[0] = Leaf(from.owner, 0, 0, 1);
        leaves[3].exited = 10 ether;
        (L2Tx[] memory txs, bytes32[] memory roots) = _one(t, _root());
        rollup.postBatch(txs, roots);
        address challenger = address(0xC4A1);
        vm.prank(challenger);
        rollup.challenge(0, txs, roots, 0, from, fromProof, to, toProof);
        assertEq(rollup.batchCount(), 0);
        assertEq(challenger.balance, 1 ether);
    }

    function test_UnchallengedFalseRootTakesEverything() public {
        L2Tx memory t = _tx(0, 1, 1 ether);
        leaves[3].exited = 10 ether;
        (L2Tx[] memory txs, bytes32[] memory roots) = _one(t, _root());
        rollup.postBatch(txs, roots);
        vm.warp(block.timestamp + 1 days);
        (bytes32[2] memory p0, bytes32[2] memory p1) = (_proof(0), _proof(1));
        vm.expectRevert("the window is over");
        rollup.challenge(0, txs, roots, 0, leaves[0], p0, leaves[1], p1);
        rollup.withdraw(3, leaves[3], _proof(3));
        assertEq(leaves[3].owner.balance, 10 ether);
    }
}
