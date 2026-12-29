A relative lock has only 16 bits for its length. `OP_CHECKSEQUENCEVERIFY` looks at the lowest 16 bits of the number and at one more bit that says whether they count blocks or units of 512 seconds. 105120 does not fit: what is left is 39584 blocks, about nine months. Nothing warns about this. The script is valid and does something else than its comment says.

The longest relative lock is 65535 blocks, about 15 months, or about a year when counted in time. For longer, use an absolute lock. The coin was created in block 900000, so:

`1005120 OP_CHECKLOCKTIMEVERIFY OP_DROP`

The spending transaction then has to set its lock time to at least that block, and no block accepts it earlier.

The two locks are not the same thing. A relative lock starts again every time the money moves, so the owner can keep pushing the date back by spending to themselves. With an absolute lock the owner has to move the money to a script with a new date before the old one comes.

What would not help: 65535 in either unit. It is the most there is, and it is not two years.
