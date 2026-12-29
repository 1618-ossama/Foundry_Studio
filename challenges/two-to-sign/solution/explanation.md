`OP_CHECKSIG` does not stop a script when a signature is wrong. It puts true or false on the stack and goes on. `OP_DROP` then removes that answer without looking at it, so the bank's check decides nothing: an empty item in place of the bank's signature spends the coin.

The fix is `OP_CHECKSIGVERIFY`, which ends the script unless the signature is valid and leaves nothing behind:

`<pub:bank> OP_CHECKSIGVERIFY <pub:you> OP_CHECKSIG`

What would not help: asking that the item is not empty. Any bytes pass that test. Nodes refuse to pass on a transaction with a signature that is wrong but not empty (the rule is called NULLFAIL), but it is not a rule for blocks, so a miner can still include it. A script has to be safe against what a block may contain.
