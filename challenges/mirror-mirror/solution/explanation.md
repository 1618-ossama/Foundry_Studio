`withdraw` takes the shares out of `totalShares`, sends the ether, and only then lowers `totalAssets`. While the receiver has control, the pool counts fewer shares and still all the ether, so `pricePerShare` is too high. The lock does not help: nobody enters the pool a second time. The one who is misled is the lender, which reads the price in the middle of the change and lends against it. The collateral left behind is worth less than the loan.

This is **read-only reentrancy**. Code that only reads looks harmless, and the contract being read looks protected, so it passes review from both sides.

**Fix in the pool** (what the solution here does): finish all bookkeeping before the ether leaves, so that there is no moment at which the two numbers disagree. It protects every reader, including ones that do not exist yet. Making `pricePerShare` revert while the pool is locked works as well.

**Fix in the lender:** refuse to act on the price while `pool.locked()` is true, in *every* place that uses it. Borrowing is the obvious one; `removeCollateral` relies on the same number. This works when the other contract cannot be changed, and it needs that contract to show its state in some way.

**What does not help:** a lock on the lender (it is not entered twice either), a lock on share transfers (the collateral can be put up beforehand), or checking that the borrower is not the one being paid (a second account can borrow).

The pattern has been exploited for real against protocols that priced collateral from a Curve pool's `get_virtual_price` while that pool was paying out ether.
