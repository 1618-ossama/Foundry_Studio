// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

struct Message {
    uint256 fromChain;
    address fromBridge;
    uint256 toChain;
    address toBridge;
    uint256 nonce;
    address recipient;
    uint256 amount;
}

/// @notice One end of a two-chain bridge. A contract cannot read another chain: it takes the word of
/// its validators, who sign the id of each message they have seen on the other side. Whoever
/// carries the message and signatures (the relayer) needs no trust.
/// @dev A teaching bridge, not for real funds.
abstract contract Bridge {
    address public immutable owner;
    uint256 public immutable threshold;
    mapping(address => bool) public isValidator;

    uint256 public peerChain;
    address public peer;
    uint256 public sent;
    mapping(bytes32 => bool) public processed;

    /// @dev Lab switches to see what each check is for. A real bridge has no way to turn them off.
    bool public checkReplay = true;
    bool public checkSignatures = true;

    event Sent(bytes32 indexed id, Message message);
    event Received(bytes32 indexed id, Message message);

    error NotOwner();
    error AlreadyConnected();
    error NothingToSend();
    error NotForThisBridge();
    error UnknownSource();
    error AlreadyProcessed(bytes32 id);
    error BadSignature();
    error NotEnoughSignatures(uint256 valid, uint256 needed);

    constructor(address[] memory validators, uint256 threshold_) {
        require(threshold_ > 0 && threshold_ <= validators.length, "bad threshold");
        owner = msg.sender;
        threshold = threshold_;
        for (uint256 i; i < validators.length; i++) {
            isValidator[validators[i]] = true;
        }
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice Names the other end, once.
    function connect(uint256 chain, address bridge) external onlyOwner {
        if (peer != address(0)) revert AlreadyConnected();
        peerChain = chain;
        peer = bridge;
    }

    function setChecks(bool replay, bool signatures) external onlyOwner {
        checkReplay = replay;
        checkSignatures = signatures;
    }

    /// @notice Commits to every field, both chain ids and both bridges included, so that a signature
    /// is good for one message, in one direction, on one deployment.
    function idOf(Message memory m) public pure returns (bytes32) {
        return keccak256(abi.encode(m));
    }

    /// @param signatures 65-byte `eth_sign` signatures of the id, ordered by signer address.
    function deliver(Message calldata m, bytes[] calldata signatures) external {
        if (m.toChain != block.chainid || m.toBridge != address(this)) revert NotForThisBridge();
        if (m.fromChain != peerChain || m.fromBridge != peer) revert UnknownSource();
        bytes32 id = idOf(m);
        if (checkReplay && processed[id]) revert AlreadyProcessed(id);
        if (checkSignatures) _verify(id, signatures);
        processed[id] = true;
        emit Received(id, m);
        _release(m.recipient, m.amount);
    }

    function _send(address recipient, uint256 amount) internal returns (bytes32 id) {
        if (amount == 0 || peer == address(0)) revert NothingToSend();
        Message memory m = Message(block.chainid, address(this), peerChain, peer, sent++, recipient, amount);
        id = idOf(m);
        emit Sent(id, m);
    }

    function _verify(bytes32 id, bytes[] calldata signatures) private view {
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", id));
        address last = address(0);
        uint256 valid = 0;
        for (uint256 i; i < signatures.length; i++) {
            bytes calldata s = signatures[i];
            if (s.length != 65) revert BadSignature();
            address signer = ecrecover(digest, uint8(s[64]), bytes32(s[:32]), bytes32(s[32:64]));
            // Strictly ascending: one validator cannot count twice. A malleated copy of a signature
            // recovers the same signer, and replay is keyed on the message, not the signature.
            if (signer <= last) revert BadSignature();
            last = signer;
            if (isValidator[signer]) valid++;
        }
        if (valid < threshold) revert NotEnoughSignatures(valid, threshold);
    }

    function _release(address recipient, uint256 amount) internal virtual;
}

/// @notice The home chain of the asset: tokens wait here while their copies exist elsewhere.
contract BridgeVault is Bridge {
    Token public immutable token;

    constructor(Token token_, address[] memory validators, uint256 threshold_) Bridge(validators, threshold_) {
        token = token_;
    }

    function lock(address recipient, uint256 amount) external returns (bytes32) {
        require(token.transferFrom(msg.sender, address(this), amount));
        return _send(recipient, amount);
    }

    function _release(address recipient, uint256 amount) internal override {
        require(token.transfer(recipient, amount));
    }
}

/// @notice The other chain: mints a wrapped token for what was locked and burns it on the way back.
contract BridgeMinter is Bridge {
    Token public immutable token;

    constructor(address[] memory validators, uint256 threshold_) Bridge(validators, threshold_) {
        token = new Token("wCOIN", address(this));
    }

    function burn(address recipient, uint256 amount) external returns (bytes32) {
        token.burn(msg.sender, amount);
        return _send(recipient, amount);
    }

    function _release(address recipient, uint256 amount) internal override {
        token.mint(recipient, amount);
    }
}
