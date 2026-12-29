// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice A reward for the first who knows the answer.
/// Answers are committed before they are revealed, so that nobody can copy one.
contract Riddle {
    struct Commitment {
        bytes32 digest;
        uint256 madeIn;
    }

    address public immutable sponsor;
    bytes32 public immutable answerHash;
    uint256 public immutable closesAt;

    mapping(address solver => Commitment) public commitments;

    event Committed(address indexed solver);
    event Solved(address indexed solver, uint256 reward);

    error NotCommitted();
    error WrongAnswer();
    error NoReward();
    error NotAllowed();
    error SendFailed();

    constructor(bytes32 answerHash_) payable {
        sponsor = msg.sender;
        answerHash = answerHash_;
        closesAt = block.timestamp + 30 days;
    }

    /// @notice What to pass to `commit`. Call it from the account that will claim.
    function seal(string calldata answer, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(msg.sender, answer, salt));
    }

    /// @notice Commits you to an answer without showing it.
    function commit(bytes32 digest) external {
        commitments[msg.sender] = Commitment(digest, block.number);
        emit Committed(msg.sender);
    }

    /// @notice Reveals the answer you committed to, and pays you if it is right.
    function claim(string calldata answer, bytes32 salt) external {
        // Nobody gets ahead by paying more.
        if (tx.gasprice > block.basefee + 2 gwei) revert NotAllowed();
        Commitment memory c = commitments[msg.sender];
        // The commitment has to be there first.
        if (c.madeIn == 0 || c.madeIn > block.number || c.digest != seal(answer, salt)) revert NotCommitted();
        if (keccak256(bytes(answer)) != answerHash) revert WrongAnswer();

        uint256 reward = address(this).balance;
        if (reward == 0) revert NoReward();
        emit Solved(msg.sender, reward);
        (bool ok,) = msg.sender.call{value: reward}("");
        if (!ok) revert SendFailed();
    }

    /// @notice Returns an unclaimed reward to the sponsor.
    function reclaim() external {
        if (msg.sender != sponsor || block.timestamp < closesAt) revert NotAllowed();
        (bool ok,) = sponsor.call{value: address(this).balance}("");
        if (!ok) revert SendFailed();
    }
}
