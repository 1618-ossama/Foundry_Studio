The number is made of the last block's hash, the current time and the player's address. None of these is secret from somebody acting in the same block: a contract reads the same values, does the same sum, and bets only on the answer. That the draw happens "later", in `settle`, changes nothing, because whoever bets can call `settle` straight away, or wait and call it in a block whose draw suits them.

**The fix** keeps the two steps and changes what they use. A bet is now decided by the block that follows the one it was placed in. That block does not exist yet when the guess is made, and its hash does not change afterwards, so it makes no difference when anyone settles. The hash can only be read for 256 blocks. After that it reads as zero, which anybody can predict, so a bet settled too late has to count as lost.

Its limits: whoever builds the deciding block has some say in its hash, and can give up a block that would make them lose. With a small prize that is not worth it; with a large one it may be. For more at stake, use a commit and reveal scheme, where a secret is committed to before the bets and revealed after, or an oracle that supplies verifiable randomness. Each has its own rules to get right, such as what happens when somebody never reveals.

What would not help:

- **Only forbidding settlement in the same block** leaves the number depending on when `settle` is called. The player waits for a winning block.
- **Forgetting the 256 block limit** lets a player bet on the number that a zero hash gives, and wait.
- **Refusing contracts** turns away wallet contracts, and does not stop somebody who simply picks the moment to settle.
- **Using `block.prevrandao` at settlement** instead of the block hash has the same problem: the value is known inside the transaction that uses it.
