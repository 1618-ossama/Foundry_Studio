// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

struct Call {
    address to;
    uint256 value;
    bytes data;
}

/// An account made of code. For learning: not audited, and far less than a real smart account.
contract SmartAccount {
    address public immutable owner;
    /// May only send ether, and only up to the limit each day.
    address public immutable secondKey;
    uint256 public immutable dailyLimit;
    address public immutable entryPoint;
    /// Counts the signed batches, so that a signature works once.
    uint256 public nonce;
    mapping(uint256 day => uint256) public spent;

    error BadSignature();
    error OverDailyLimit(uint256 leftToday);
    error SecondKeyCanOnlySendEther();
    error OnlyEntryPoint();

    constructor(address owner_, address secondKey_, uint256 dailyLimit_, address entryPoint_) payable {
        (owner, secondKey, dailyLimit, entryPoint) = (owner_, secondKey_, dailyLimit_, entryPoint_);
    }

    receive() external payable {}

    function digest(Call[] calldata calls) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), nonce, calls));
    }

    /// Anybody may send this. What counts is who signed, not who pays the gas.
    function execute(Call[] calldata calls, bytes calldata signature) external {
        address signer = recover(digest(calls), signature);
        nonce++;
        if (signer != owner) {
            if (signer == address(0) || signer != secondKey) revert BadSignature();
            _spend(calls);
        }
        _run(calls);
    }

    /// For operations. The entry point has asked validateOp first.
    function run(Call[] calldata calls) external {
        if (msg.sender != entryPoint) revert OnlyEntryPoint();
        _run(calls);
    }

    function validateOp(bytes32 opHash, bytes calldata signature) external view returns (bool) {
        address signer = recover(opHash, signature);
        return signer != address(0) && signer == owner;
    }

    function leftToday() public view returns (uint256) {
        return dailyLimit - spent[block.timestamp / 1 days];
    }

    function _spend(Call[] calldata calls) private {
        uint256 total;
        for (uint256 i; i < calls.length; i++) {
            if (calls[i].data.length != 0 || calls[i].to == address(this)) revert SecondKeyCanOnlySendEther();
            total += calls[i].value;
        }
        uint256 left = leftToday();
        if (total > left) revert OverDailyLimit(left);
        spent[block.timestamp / 1 days] += total;
    }

    /// All calls succeed, or none of them happens.
    function _run(Call[] calldata calls) private {
        for (uint256 i; i < calls.length; i++) {
            (bool ok, bytes memory out) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly {
                    revert(add(out, 32), mload(out))
                }
            }
        }
    }

    function recover(bytes32 hash, bytes calldata signature) internal pure returns (address) {
        if (signature.length != 65) return address(0);
        return ecrecover(hash, uint8(signature[64]), bytes32(signature[0:32]), bytes32(signature[32:64]));
    }
}

/// Something to call, which remembers who called.
contract Board {
    address public lastCaller;
    uint256 public pokes;

    function poke() external {
        lastCaller = msg.sender;
        pokes++;
    }
}
