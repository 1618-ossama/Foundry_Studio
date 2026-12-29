Committing first is the right idea: a claim shows the answer to everybody while it waits to be mined, and the commitment is meant to prove that the claimer knew it before. The check proves less than that. It refuses a commitment from a future block, which cannot exist, and lets through one made in the current block. So somebody who reads Alice's claim can commit to the same answer and claim it, both ahead of Alice and in the same block.

**The fix** is one character: the commitment must come from an earlier block (`madeIn` smaller than `block.number`). By the time the answer can be read, it is too late to make such a commitment before the waiting claim is mined, if that goes into the current block. The commitment already includes the sender's address, so copying Alice's commitment does not help either.

One block is the least that works. If whoever orders transactions can hold a claim back for a block, they can commit in one block and claim in the next, ahead of it. A contract with more at stake asks for a longer wait, or lets reveals gather for a while before anyone is paid.

What would not help:

- **Refusing contracts** changes nothing: two ordinary transactions do the same.
- **A limit on the gas price** does not decide the order. Whoever builds the block puts transactions in whatever order they like, and private arrangements with them do not show in the price.
- **Hiding the answer better** is not possible: what a transaction carries is public before it is mined, unless it is sent to the block builder privately, which the contract cannot require.

Getting ahead of a waiting transaction is called front-running.
