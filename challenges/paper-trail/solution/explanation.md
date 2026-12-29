A signature says that somebody agreed to exactly the bytes they signed, and nothing more. The manager signed "this recipient, this amount". That sentence is as true at the events fund as at the research fund, and as true the second time as the first.

The fund tried to stop a second use by remembering the signature. But one message has more than one valid signature: if (r, s, v) is one, then (r, n - s, the other v) is another, where n is the order of the curve. Anybody can compute it without the key, and its hash is different, so it looks like a new voucher. This is called signature malleability.

**The fix** is to sign everything that makes a payment this one payment: the chain, the fund's address, the recipient, and a nonce that goes up when the voucher is paid. Once it has been used, the digest the fund computes is different and neither form of the signature matches. No list of signatures is needed. In real code, use EIP-712 for the message and a maintained library for recovery.

What would not have been enough:

- Refusing the higher value of `s` removes the twin signature, but the other fund still accepts the original.
- Adding the fund's address alone stops the move to the other fund, but not the twin.
- Remembering the signed message instead of the signature stops the twin, but each fund keeps its own memory.

The chain id matters for the same reason as the address: the same contract can exist at the same address on another chain, or on both sides of a chain split. The checks of this challenge run on one chain and cannot tell whether your fix has it.
