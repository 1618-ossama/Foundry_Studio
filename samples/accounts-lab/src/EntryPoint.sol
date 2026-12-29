// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// A signed wish of an account. Somebody else turns it into a transaction.
struct Op {
    address account;
    uint256 nonce;
    /// The call the entry point makes on the account.
    bytes data;
    uint256 callGas;
    /// The most that may be charged, in wei.
    uint256 maxFee;
    /// Who pays instead of the account, or zero.
    address paymaster;
    bytes signature;
}

interface IAccount {
    function validateOp(bytes32 opHash, bytes calldata signature) external view returns (bool);
}

interface IPaymaster {
    function validatePaymaster(address account, uint256 maxFee) external view returns (bool);
}

/// The idea of ERC-4337 in little. The real entry point does much more: see the lesson.
contract MiniEntryPoint {
    uint256 private constant VALIDATION_GAS = 100_000;
    /// Gas of the transaction that the measurement does not see.
    uint256 private constant OVERHEAD = 45_000;

    mapping(address => uint256) public deposits;
    mapping(address => uint256) public nonces;

    event Handled(bytes32 indexed opHash, address indexed account, address payer, bool success, uint256 fee);

    error FailedOp(uint256 index, string reason);

    function depositFor(address payer) external payable {
        deposits[payer] += msg.value;
    }

    function hashOf(Op calldata op) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), op.account, op.nonce, keccak256(op.data), op.callGas, op.maxFee, op.paymaster));
    }

    /// A bundler calls this and pays the gas. Each operation is checked, then run, and its payer is
    /// charged. One operation that fails the checks reverts everything, and then nobody pays the bundler.
    function handleOps(Op[] calldata ops, address payable beneficiary) external {
        uint256 earned;
        for (uint256 i; i < ops.length; i++) {
            uint256 start = gasleft();
            Op calldata op = ops[i];
            bytes32 opHash = hashOf(op);

            // Validation.
            if (op.nonce != nonces[op.account]) revert FailedOp(i, "wrong nonce");
            if (!IAccount(op.account).validateOp{gas: VALIDATION_GAS}(opHash, op.signature)) revert FailedOp(i, "signature refused");
            address payer = op.account;
            if (op.paymaster != address(0)) {
                payer = op.paymaster;
                if (!IPaymaster(payer).validatePaymaster{gas: VALIDATION_GAS}(op.account, op.maxFee)) revert FailedOp(i, "paymaster refused");
            }
            if (deposits[payer] < op.maxFee) revert FailedOp(i, "deposit too small");
            nonces[op.account]++;
            deposits[payer] -= op.maxFee;

            // Execution. It may fail, and is paid for all the same.
            if (gasleft() < op.callGas + op.callGas / 63 + 50_000) revert FailedOp(i, "not enough gas");
            (bool success,) = op.account.call{gas: op.callGas}(op.data);

            uint256 fee = (start - gasleft() + OVERHEAD) * tx.gasprice;
            if (fee > op.maxFee) fee = op.maxFee;
            deposits[payer] += op.maxFee - fee;
            earned += fee;
            emit Handled(opHash, op.account, payer, success, fee);
        }
        (bool sent,) = beneficiary.call{value: earned}("");
        require(sent, "beneficiary refused");
    }
}

/// Pays for the accounts its owner has put on the list.
contract Paymaster {
    address public immutable owner;
    mapping(address => bool) public sponsored;

    constructor() {
        owner = msg.sender;
    }

    function allow(address account) external {
        require(msg.sender == owner, "not the owner");
        sponsored[account] = true;
    }

    function validatePaymaster(address account, uint256) external view returns (bool) {
        return sponsored[account];
    }
}
