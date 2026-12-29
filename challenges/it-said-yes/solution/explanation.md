`save` and `saveFor` ask the token to move tokens and then record the amount, whatever the token answered. A call that returns `false` is not an error to the EVM: the code after it runs as usual. The assumption was that a transfer which does not happen stops the transaction. Some tokens do that, this one does not, so anybody could be credited with tokens they never paid in and take out what others had saved.

**The fix** is to look at the answer in both places: `require(token.transferFrom(...), "transfer failed")`. It works with tokens that return `false` and with tokens that revert.

For a box that takes any token there are two more things to know. Some widely used tokens, USDT on Ethereum for one, return nothing at all, and the plain `require` form cannot call them. OpenZeppelin's `SafeERC20` handles all three kinds, and is what you would normally use. Some tokens also keep a fee, so that less arrives than was asked for; counting the box's balance before and after the transfer covers that.

**What does not help:** looking at the allowance and the balance first (an approval costs nothing, and a token may have reasons of its own to refuse), checking only one of the two ways in, or changing this particular token while the box goes on believing every other one.

The same applies to `call` and `send`: they report failure in their return value, and ignoring it records a payment that may not have happened.
