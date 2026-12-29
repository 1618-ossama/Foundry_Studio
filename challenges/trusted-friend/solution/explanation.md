`onlyFund` asks whether the caller is the fund, and takes that to mean "the council decided this". But `approve` is not the only place where the fund calls out. `pay` calls any address with any function, and nothing stops that address from being the fund itself. Then `msg.sender` is the fund, while the one deciding is an ordinary account.

The arguments line up as well: `pay` passes (payer, note), and both `grant` and `appoint` take (address, uint256). Paying zero is enough, so nothing is needed to begin with.

**The fix** is to refuse `to == address(this)` in `pay`. The deeper point is that "the caller is me" only proves something if every call the contract makes is one it chose itself. Contracts that both make calls on request and trust their own calls should keep the two apart, for instance by sending requested calls through a separate helper contract that nothing trusts.

What would not have been enough:

- Refusing the `grant` selector leaves `appoint`: the attacker takes two council seats and then grants by the book.
- A flag that lets `grant` run only inside a carried motion has the same gap.
- A reentrancy lock on `pay` does not help, because `grant` and `appoint` are not `pay`.

Requiring `amount > 0` would happen to work today, since neither function accepts ether, but it would stop working as soon as one did.

Poly Network in 2021 is a well-known case of this pattern: a contract that could be made to call a target and function chosen by the sender was itself the privileged caller of the contract holding the keys.
