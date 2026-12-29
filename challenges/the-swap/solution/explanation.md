Two locks behind the same hash only belong together if they accept the same secrets. This script accepts a secret of any length up to the limit of 520 bytes, the other chain only one of 32. A secret of 80 bytes opens this lock and not the other: you take Bob's coin, and Bob cannot use what you revealed.

The fix is to ask for the length before the hash:

`OP_SIZE 32 OP_EQUALVERIFY OP_SHA256 <sha256:secret> OP_EQUALVERIFY`

`OP_SIZE` puts the length on the stack and leaves the item where it was. The hash locks in Lightning's scripts ask for exactly 32 bytes as well.

What would not help: only an upper limit, which still lets shorter secrets through, or refusing the one length that was used against you. Where Bob cannot see the other chain's rules in advance, Bob should ask before locking any money.
