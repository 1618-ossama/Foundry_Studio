The claim branch asks for the code word and nothing else. A hash lock proves that somebody knows the word. It does not say who. While Bob's claim waits for a block, everybody can read the word in it, and anybody can send a transaction of their own that pays themselves. A miner can do so without even racing: they simply put their own transaction in the block.

The fix is to ask for Bob's signature as well:

`OP_SHA256 <sha256:secret> OP_EQUALVERIFY <pub:bob> OP_CHECKSIG`

A signature covers the outputs of the transaction, so a copy that pays somebody else is not valid. The word can still be read by everybody, and that no longer matters.

What would not help: asking for any signature, with the key supplied by the spender (the thief supplies their own), or a longer code word (it is revealed in full anyway). This is why the hash locks of payment channels are paired with a signature.
