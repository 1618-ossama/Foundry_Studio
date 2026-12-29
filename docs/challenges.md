# Writing audit challenges

A challenge is a flawed contract, or a flawed [Bitcoin script](#challenges-about-bitcoin-scripts). The player writes an exploit, then fixes it. Both are checked by running them. For a contract that happens in a copy the player does not work in; `challenges/two-doors` is a complete example.

```
challenges/<id>/                 id: lower-case words with hyphens; it gives nothing away
  challenge.json                 title, topic, level 1-3, brief, goal, 2-5 hints
  project/src/*.sol              the flawed contract, and what it needs
  project/test/Scenario.sol      sets the scene, runs the exploit, decides whether it worked
  project/test/Exploit.t.sol     the template: `contract Exploit is Scenario`, with an empty exploit()
  check/Function.t.sol           `contract FunctionTest`: what the contract has to do, flawed or fixed
  check/Variants.t.sol           further exploits, each a contract `is Scenario`
  solution/Exploit.t.sol         an exploit that works
  solution/src/*.sol             the changed files of a proper fix
  solution/explanation.md        what is wrong, why, and what else would or would not help
  wrong/<name>/src/*.sol         plausible fixes that miss the point, at least one
```

`topic` is one of the ids of the audit checklist: `access`, `reentrancy`, `origin`, `oracle`, `signatures`, `upgrades`, `rounding`, `calls`, `dos`, `chance`, `ether`, `ordering`, `privileges`, `assembly`.

## How an answer is judged

- **Exploit:** the player's `test/` folder runs against the original `src/` and the original `Scenario.sol`.
- **Fix:** the player's `src/` has to pass every test in `FunctionTest`, while the known exploit, every variant and the player's own exploit have to fail. If a scenario's `setUp` fails, the contract counts as broken, not as safe.

`cargo test -p studio-core --test challenges` checks all of this for every challenge, and that the flawed contract does its job, the template is not a solution, the proper fix is accepted and every wrong fix is refused. `CHALLENGE=<id>` limits it to one.

## What makes a good one

- **One flaw**, the kind that gets through reviews, in a contract that somebody might really write: 40 to 150 lines, readable, with the comments its author would have written. Neither code nor comments hint at the flaw. No other serious flaw: a player who finds another way in should not have to wonder which one is meant.
- **The brief says what the contract is for**, as its author would. The goal says what the attacker should end up with, in terms the scenario checks. Neither names the class of flaw.
- **Hints go from a question to nearly the answer.** The first says where to look, the last how it works, without code.
- **The attacker is an ordinary account** with what the scenario gives them. `exploit()` runs as `attacker`, through `vm.startPrank(attacker, attacker)`. The solution uses no cheatcodes except `vm.warp`, `vm.roll`, `vm.sign`, `vm.addr` and `makeAddr`, and warping only if the scenario says that time may pass. The check refuses an exploit with any other. A key that the attacker must not have is drawn with `vm.randomUint` into a local variable of `setUp`: one from `makeAddrAndKey` could be made again.
- **The scenario checks damage**, not steps: what was gained or lost, with messages that say what is still missing. It must not be won by accident or by doing nothing. If somebody else has to act, let the scenario do it before or after `exploit()`.
- **`FunctionTest` protects the contract's purpose**, so that switching a feature off is no fix. Cover every function, ordinary use by several people, and the limits. It has to pass on the flawed contract, too, so what the flaw breaks belongs in the variants. It must not demand a detail that a different proper fix would change, such as an exact error, an event order or a private layout.
- **Variants** use the same flaw another way, so that a fix has to remove the cause. Each has to work on the flawed contract.
- **A wrong fix** is what a hurried developer would do: check the caller for being a contract, guard one of two paths, compare with one special value.
- **The explanation** is for someone who has just solved it or given up: what assumption was wrong, the fix and why it works, what would not have helped, and where this has happened for real if you are certain of it. No invented incidents, dates or amounts.
- Self-contained Solidity `^0.8.20`; no dependency but `forge-std` in tests. A Solidity contract cannot create copies of itself.

## Challenges about Bitcoin scripts

`"kind": "script"` in `challenge.json` makes a challenge about a flawed locking script; without it the kind is `contract`. The player spends the coin without the right to, by writing unlocking data, and then rewrites the script. The app's own interpreter (`script.rs`) judges both, so neither Foundry nor Bitcoin Core is needed. `challenges/the-courier` is a complete example.

```
challenges/<id>/
  challenge.json          as above, with `kind`, `situation`, `keys` and, if any, `secrets`
  script.txt              the flawed script, with names for keys and hashes; # starts a comment
  check/cases.json        "rightful": spends a fix has to allow; "attacks": spends it has to refuse
  solution/exploit.json   { "witness", "locktime", "sequence" }
  solution/script.txt     a proper fix
  solution/explanation.md
  wrong/<name>/script.txt plausible fixes that miss the point, at least one
```

- `situation` is `{ "height", "age", "value" }`: the chain's height, how many blocks ago the coin was mined, and its amount in sat. The coin is a P2WSH output of the script.
- `keys` maps a name to who holds it. `you` is the player's. `secrets` maps a name to `{ "text", "known", "note" }`: the note is shown to the player, the text only if `known`.
- **Names:** `<pub:alice>`, `<secret>` (by its own name), `<sha256:…>` and `<hash160:…>` of either, and, in unlocking data only, `<sig:alice>`: a SIGHASH_ALL signature of the spending transaction, which has version 2, the case's lock time and sequence, and one output. The player may write `<sig:you>` and no other signature, and no secret that is not `known`.
- **A case** is `{ "name", "witness", "locktime"?, "sequence"?, "now"?, "with"? }`. `witness` is one string or several, any one of which will do. `now` replaces `height` and `age`. `with` gives secrets another value for this case, which changes their hashes in the script too. Unlocking data is written bottom of the stack first; the script itself is added.

### How an answer is judged

- A spend has to be one a block could hold: the script passes the consensus rules, the lock time has passed (BIP65) and the coin is old enough for the sequence (BIP68, with ten minutes to a block).
- **Exploit:** the player's spend of the original script, at `situation`.
- **Fix:** every `rightful` case has to spend the player's script, under the rules nodes relay by as well. Every `attacks` case has to fail under the block rules alone, because a thief can go to a miner. So does the player's own exploit, and a few simple spends (no data, `0`, `1`, `<sig:you>` with these) that would show a door left open.
- A fixed script is refused if it is over 3600 bytes, contains a secret or a signature, gives `<pub:you>` a part the original did not, or holds data longer than 5 bytes that is not one of the names. This keeps a key of the player's own out of it.

### What makes a good one

The rules above hold here too. In addition:

- The panel tells the player that everybody with a right to the coin must still be able to spend it, **with the same data as before or with a signature of theirs added**. Give each rightful case every form that a proper fix would take, and the one the flawed script takes: all of them have to pass on the flawed script.
- At least two attacks have to work on the flawed script. The others hold a fix: a condition dropped, a signer left out, a time lock that opens early.
- Name a case as a sentence about who does what. The names are shown when a rightful spend breaks, never the data.
- A wrong fix has to be a script that is accepted for judging and refused for what it does.
