`bid` repays the previous leader before it can succeed, and gives up if the payment fails. That assumes everybody who bids can be paid and wants to be. A contract decides for itself what happens when ether arrives: without a `receive` function it refuses, and so every later bid fails. Its owner is then the last bidder and wins at whatever price they chose.

**The fix** is to stop paying one user in the middle of another user's action. `bid` only notes in `owed` what the previous leader has coming, and they collect it with `withdraw`, which the contract already has for the seller. A payment that fails now holds up nobody but the one being paid, and the money stays booked until they can take it.

What would not help:

- **Ignoring the result of the payment** keeps the auction going, but an honest wallet that could not be paid at that moment loses its ether for good.
- **Booking the refund when the payment fails** is better, but the call still hands the receiver nearly all the gas. A receiver that burns it leaves too little to finish the bid. Sending first is only safe with a fixed gas limit on the call, so that enough is left to write the refund down.
- **Refusing contracts as bidders** shuts out wallet contracts, and a contract that bids from its constructor has no code yet, so the check does not see it.

This is often called a denial of service through a failing send; the pattern that avoids it is known as "pull over push". The King of the Ether Throne game is a well-known real case of payments to a previous leader that did not arrive.
