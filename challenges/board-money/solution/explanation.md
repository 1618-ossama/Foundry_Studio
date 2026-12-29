`x min max OP_WITHIN` includes the lower bound and leaves out the upper one. `1 4 OP_WITHIN` therefore accepts 1, 2 and 3, and with 1 the multisig asks for a single signature. Any one of the three can move the money.

The fix is `2 4 OP_WITHIN`, which accepts 2 and 3. A script that needs exactly two is simpler still, and then the spender has no say at all:

`2 <pub:alice> <pub:bob> <pub:you> 3 OP_CHECKMULTISIG`

What would not help: refusing the exact item 1 with `OP_EQUAL`. It compares bytes, and the number one can also be written as two bytes, `0100`. Nodes do not pass such a number on, but a block may contain it. The lesson is to let a script decide the threshold itself, or to test the range with numbers and check both ends.
