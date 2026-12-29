// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// An account on the rollup. It exists only as a leaf under a state root.
struct Leaf {
    address owner;
    uint256 balance;
    /// Everything ever moved out to the main chain.
    uint256 exited;
    uint256 nonce;
}

/// A transaction on the rollup. Sending to oneself moves the amount out to the main chain.
struct L2Tx {
    uint8 from;
    uint8 to;
    uint256 amount;
    bytes signature;
}

/// An optimistic rollup with four accounts and a tree of height two. For learning only.
contract SmallRollup {
    uint256 public constant WINDOW = 1 days;
    uint256 private constant SLOTS = 4;

    address public immutable sequencer;
    /// The sequencer's own money, lost if one of its roots is shown to be wrong.
    uint256 public bond;

    struct Batch {
        bytes32 prevRoot;
        bytes32 root;
        /// Hash of the transactions and the roots, which are in the calldata of postBatch.
        bytes32 commitment;
        uint256 postedAt;
    }

    Batch[] public batches;
    bytes32 public genesisRoot;
    uint256 public joined;
    bytes32[4] private leaves;
    mapping(uint256 slot => uint256) public paid;

    event Joined(uint8 slot, address owner, uint256 amount);
    event Posted(uint256 batch, bytes32 root);
    event FraudProven(uint256 batch, uint256 index, bytes32 claimed, bytes32 correct);
    event Withdrawn(uint8 slot, address to, uint256 amount);

    constructor() payable {
        sequencer = msg.sender;
        bond = msg.value;
    }

    /// A deposit. Here the four accounts join once, before the first batch.
    function join(address owner) external payable {
        require(joined < SLOTS, "full");
        leaves[joined] = leafHash(Leaf(owner, msg.value, 0, 0));
        emit Joined(uint8(joined), owner, msg.value);
        if (++joined == SLOTS) genesisRoot = node(node(leaves[0], leaves[1]), node(leaves[2], leaves[3]));
    }

    function batchCount() external view returns (uint256) {
        return batches.length;
    }

    function latestRoot() public view returns (bytes32) {
        return batches.length == 0 ? genesisRoot : batches[batches.length - 1].root;
    }

    /// The newest root that nobody can challenge any more.
    function finalRoot() public view returns (bytes32) {
        for (uint256 i = batches.length; i > 0; i--) {
            if (block.timestamp >= batches[i - 1].postedAt + WINDOW) return batches[i - 1].root;
        }
        return genesisRoot;
    }

    /// The contract does not check the roots. roots[i] is the claimed state after txs[i].
    function postBatch(L2Tx[] calldata txs, bytes32[] calldata roots) external {
        require(msg.sender == sequencer, "not the sequencer");
        require(joined == SLOTS && bond > 0, "not open");
        require(txs.length > 0 && txs.length == roots.length, "one root for each transaction");
        batches.push(Batch(latestRoot(), roots[roots.length - 1], keccak256(abi.encode(txs, roots)), block.timestamp));
        emit Posted(batches.length - 1, roots[roots.length - 1]);
    }

    /// The fraud proof: one transaction of a batch is executed here, against proofs of the two
    /// accounts it touches. If the result is not the claimed root, that batch and all after it go.
    function challenge(
        uint256 batch,
        L2Tx[] calldata txs,
        bytes32[] calldata roots,
        uint256 index,
        Leaf calldata sender,
        bytes32[2] calldata senderProof,
        Leaf calldata receiver,
        bytes32[2] calldata receiverProof
    ) external {
        Batch storage b = batches[batch];
        require(block.timestamp < b.postedAt + WINDOW, "the window is over");
        require(keccak256(abi.encode(txs, roots)) == b.commitment, "not the posted batch");
        bytes32 before = index == 0 ? b.prevRoot : roots[index - 1];
        L2Tx calldata t = txs[index];
        require(rootFrom(leafHash(sender), t.from, senderProof) == before, "wrong proof for the sender");

        // A transaction the rules forbid makes any claimed root wrong: correct stays zero.
        bytes32 correct;
        if (t.to < SLOTS && sender.balance >= t.amount && signedBy(t, sender.nonce) == sender.owner) {
            Leaf memory s = Leaf(sender.owner, sender.balance - t.amount, sender.exited, sender.nonce + 1);
            if (t.to == t.from) s.exited += t.amount;
            correct = rootFrom(leafHash(s), t.from, senderProof);
            if (t.to != t.from) {
                require(rootFrom(leafHash(receiver), t.to, receiverProof) == correct, "wrong proof for the receiver");
                Leaf memory r = Leaf(receiver.owner, receiver.balance + t.amount, receiver.exited, receiver.nonce);
                correct = rootFrom(leafHash(r), t.to, receiverProof);
            }
        }
        require(correct != roots[index], "the root is correct");

        emit FraudProven(batch, index, roots[index], correct);
        while (batches.length > batch) batches.pop();
        uint256 reward = bond;
        bond = 0;
        (bool ok,) = msg.sender.call{value: reward}("");
        require(ok);
    }

    /// Pays what an account has moved out, as shown by a proof against a final root.
    function withdraw(uint8 slot, Leaf calldata leaf, bytes32[2] calldata proof) external {
        require(rootFrom(leafHash(leaf), slot, proof) == finalRoot(), "not in the final root");
        uint256 amount = leaf.exited - paid[slot];
        require(amount > 0, "nothing to withdraw");
        paid[slot] = leaf.exited;
        emit Withdrawn(slot, leaf.owner, amount);
        (bool ok,) = leaf.owner.call{value: amount}("");
        require(ok);
    }

    function txHash(uint8 from, uint8 to, uint256 amount, uint256 nonce) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), from, to, amount, nonce));
    }

    function signedBy(L2Tx calldata t, uint256 nonce) private view returns (address) {
        bytes calldata sig = t.signature;
        if (sig.length != 65) return address(0);
        return ecrecover(txHash(t.from, t.to, t.amount, nonce), uint8(sig[64]), bytes32(sig[0:32]), bytes32(sig[32:64]));
    }

    function leafHash(Leaf memory l) public pure returns (bytes32) {
        return keccak256(abi.encode(l.owner, l.balance, l.exited, l.nonce));
    }

    function node(bytes32 a, bytes32 b) private pure returns (bytes32) {
        return keccak256(abi.encode(a, b));
    }

    /// proof[0] is the leaf beside, proof[1] the hash of the other pair.
    function rootFrom(bytes32 leaf, uint8 slot, bytes32[2] calldata proof) private pure returns (bytes32) {
        bytes32 pair = slot & 1 == 0 ? node(leaf, proof[0]) : node(proof[0], leaf);
        return slot & 2 == 0 ? node(pair, proof[1]) : node(proof[1], pair);
    }
}
