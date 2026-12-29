// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Pays out grants against vouchers that the manager signs off chain.
contract GrantFund {
    /// The account whose signature authorises a payment.
    address public immutable manager;

    /// Vouchers that have been paid.
    mapping(bytes32 signatureHash => bool) public spent;

    event Funded(address indexed from, uint256 amount);
    event Claimed(address indexed recipient, uint256 amount);

    error BadSignature();
    error AlreadyClaimed();
    error PaymentFailed();

    constructor(address manager_) {
        manager = manager_;
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @notice The digest the manager signs to grant `amount` to `recipient`.
    function voucherHash(address recipient, uint256 amount) public view returns (bytes32) {
        return keccak256(abi.encode(recipient, amount));
    }

    /// @notice Pays you the amount of a voucher made out to you.
    /// @param signature The manager's signature, 65 bytes: r, s, v.
    function claim(uint256 amount, bytes calldata signature) external {
        bytes32 id = keccak256(signature);
        if (spent[id]) revert AlreadyClaimed();
        if (_signer(voucherHash(msg.sender, amount), signature) != manager) revert BadSignature();

        // Recorded before the money leaves.
        spent[id] = true;
        emit Claimed(msg.sender, amount);

        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert PaymentFailed();
    }

    function _signer(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) revert BadSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        // Only the lower of the two possible values of s.
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) revert BadSignature();
        address who = ecrecover(digest, v, r, s);
        if (who == address(0)) revert BadSignature();
        return who;
    }
}
