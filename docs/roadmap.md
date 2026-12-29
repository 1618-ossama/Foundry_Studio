# Roadmap

## The next versions

Everything to learn is an independent experiment, in any order, or a challenge that the app checks by running it. Results come from real tools; whatever is a model says so.

What has been done is in the [changelog](../CHANGELOG.md).

A comparison with today's editors, debuggers, audit tools and learning sites in December 2026 found the app strong at auditing from scope to report and at learning on real nodes, and weak at everyday things that good editors get right. So the next versions repair, shorten and simplify. They add no panels. The steps come in this order.

### 1. Reliable and honest (done)

- However much a command prints, the window keeps answering. (Done.)
- *Problems*, the status bar and the dashboard say whether the project was never built, is building, failed and why, or is fine. (Done.)
- An error message stays until it is dismissed, and can be read again later. (Done.)
- After a crash the Bitcoin chain starts again. (Done.)
- *Run tests* in the editor runs the tests of that file. (Done.)

### 2. Safety (done)

- The terminal asks for trust before it opens in a project that is not trusted. (Done.)
- What a project's `.env` could change about the programs that are started is fixed or named. (Done.)
- The explorer shows files whose names begin with a dot. Source files are written so that a crash cannot cut them off. (Done.)

### 3. A debugger for source lines (done)

- Step to the next line, into and out of calls, forwards and back; breakpoints; run to a line. (Done.)
- Variables with names and values, read from Foundry's own debugger. (Done.)

### 4. Keyboard and text size (done)

- Dialogs that hold the focus and hear Escape, a way out of the editor by keyboard, results that a screen reader announces, and a setting for the size of text. (Done.)

### 5. Shorter ways (done)

- A panel opens where you are, instead of in the one workspace it belongs to. (Done.)
- Go to a file by name, go back after a jump, and run or debug a test from its own line. (Done.)
- A fuzzer's finding goes to the audit together with the test that proves it, and the report contains the proof. (Done.)

### 6. Simpler (done)

- Aderyn is removed, because its makers have retired it. (Done.)
- One manual instead of two: the *Docs* panel shows the user guide. (Done.)
- *Security* and *Audit* share one list of findings. (Done.)

### Before publishing

- A file that says where to report a security problem, and a regular check of the dependencies for known ones. (Done; the check has not run yet, as it runs on GitHub.)
- Medusa 1.6: the copied tests assume the starting state of 1.5.1. (Done: 1.6.0 starts in the same.)
- The domain in the app's identifier has to belong to whoever publishes it, and changing it later moves everybody's data. (Done: `io.github.1618-ossama.foundry-studio`.)
- Plugin panels are marked as experimental. (Done.)
- Times are shown with the difference that the system uses, and no longer by the time zone data of the packaged browser engine. (Done.)

## Left out on purpose

These are not planned. The first three can be done in the app's terminal, and the [user guide](guide.md#what-this-app-leaves-out) shows how.

- **Deployment to live networks**, with broadcasting, confirmations, source verification and key management. The app is a laboratory: its accounts and keys are public test keys, and it should never hold one that is worth something. `forge script` with a keystore or a hardware wallet does this well.
- **Version control.** There is no view for Git, no diff and no commit. Your editor and `git` do this better.
- **Installing dependencies.** It downloads code that later runs on your machine, which should be a deliberate step: `forge install` or `forge soldeer`.
- **Halmos.** Its code has not changed since August 2025, and fixes sent by others since then have not been taken in (checked in December 2026). *Symbolic* does this kind of check with Forge itself.
- **Aderyn.** Its makers retired it in November 2026, and it cannot be installed any more. *Security* works with `forge lint` and Slither.
- **An async runtime in the core, Foundry's crates as libraries, and plugins with access to the backend.** The reasons are in [architecture.md](architecture.md#decisions).

## Also open

- An aarch64 release. The pipeline is prepared, but no such build has been run.
- Somewhere to host updates, and a release key. Signing and delta updates work once both exist.

## Later

- Challenges that need several blocks or several chains.
- L2 message passing in *Networks*, and forks for the extra chains.
- Forge's branch frontiers in *Campaigns*.
- Variables of simulated calls in the debugger.
- Marks beside `check_` functions and inherited tests in the editor.
- Limits on the CPU and memory a plugin view may use.

## Known limits

- The attack surface in *Audit* sees only calls and storage writes of assembly, takes both sides of every branch, and knows a caller check only by its form.
- x86-64 Linux only, until the aarch64 build has been tested.
- Long traces are shown without memory contents, and beyond about 300,000 steps only in part: the end of a run that failed or of a test, and the start of one that succeeded (for a transaction, its end on request). *Compare* does not know what was in the part left out. A test of more than about 1.5 million steps cannot be debugged. The end of a run is not shown if it is more than about five times as long as what can be shown, because the node would have to hold all of it.
- A constructor has no source in a trace too large to record memory, unless it is the transaction itself, nor in an imported experiment, which carries no creation code.
- *Storage* finds what stands behind a proxy only where the proxy follows ERC-1967. For another kind, attach the implementation at the proxy's address in *Contracts*.
- A change that mines no block and is made outside the app appears only when you look at a panel or the window again.
- The bridge view in *Networks* is forgotten when the app restarts.
- Forge reports no branches for loops, `switch`, `assert`, `&&` or `||`, and not that an `if` without `else` was never false. After `if (…) revert`, only the revert is counted.
- Saved results are cleaned of keys only where the key is known: from the fork's address, from an environment variable named like a secret, or from `.env`, if the value is named like a secret or looks like one (a key, a URL, a mnemonic, a long token). Campaign results cannot be saved.
- The proof of a failing fuzz or invariant test inherits the test contract, so a run of all tests runs the inherited ones a second time.
- A key written into a proof or a finding stays in the audit's report if it is in neither the environment nor `.env`.
- Medusa and Echidna call one contract that deploys without arguments. An Echidna failure that is only an `AssertionFailed` event does not fail in the copied test. The start block, time and balances of the copied test are those of Medusa 1.5.1 and 1.6.0 and of Echidna 2.4.0; another release may start elsewhere.
- The question of trust reads comments in the project's files, but not in sources that a remapping takes from outside the project.
- The consensus and gossip panels are teaching models, not client implementations.
