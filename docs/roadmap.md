# Roadmap

Everything to learn is an independent experiment, in any order, or a challenge that the app checks by running it. Results come from real tools; whatever is a model says so.

What has been done is in the [changelog](../CHANGELOG.md). Version 0.1.0 of December 2026 was the first public one.

What comes next follows what people complain about, from beginners to auditors: in the [Solidity developer survey](https://www.soliditylang.org/blog/2026/04/15/solidity-developer-survey-2025-results/), in [ten years of questions on Ethereum Stack Exchange](https://arxiv.org/abs/2610.30829), in [a study of people who use fuzzers](https://arxiv.org/abs/2506.07389), and in the open issues of the tools themselves, all read in December 2026. Where a complaint could hold for this app, too, it was tried in the app. The steps come in this order.

## Version 0.2.0: right answers, without waiting

It should be out before 26 January 2027, when the Glamsterdam upgrade reaches Ethereum's main network.

### 1. No false comfort: done

A decision in *Audit* belongs to code and no longer to a line, and a test that passed says so if it tested nothing. The [changelog](../CHANGELOG.md) has the details.

### 2. No waiting for nothing

The app is slower than Foundry itself, and need not be. On a project of 100 contracts and 500 tests, running the tests, debugging one, repairing it, building and testing again takes 16 seconds today. A first version of the repairs takes 2.4, and on a project of 5 contracts 1.3 instead of 4.6. (Measured in January 2027, without the time for drawing.)

- After a look into the debugger, Forge compiles everything again at the next build. Debug runs will get a folder of their own.
- Every build asks for syntax trees, which makes the first one four times slower. Only *Architecture* and *Audit* need them, and will ask for them themselves.
- After every build and every run the app reads all compiled contracts again. It will keep what has not changed, which also saves most of the memory.
- The debugger is prepared as soon as a test has failed, so that it opens at once.
- A test compares the app with Forge alone, so that it stays fast.

### 3. Ready for Glamsterdam

- The new instructions (`SLOTNUM`, `DUPN`, `SWAPN`, `EXCHANGE`) in *Bytecode*, the debugger and the playground.
- The new prices, and the second kind of gas, for new state. Today the debugger leaves that out: of a write that costs 108,020 gas it shows 10,100.
- The new size limit for contracts, 65,536 bytes, and the upgrade in the lists of *Node* and *Gas*.
- A fork of a block after the upgrade runs under its rules. Foundry 1.11 does not know the date yet.
- What an upgrade changes stands in one place in the code, because the next one is planned for 2027, too.

### 4. Room for the debugger

- In a window of the usual size, the debugger shows 41 characters of a line when it is opened from the editor, 80 beside the tests, and only 67 with the whole width, because opcodes and stack take the room. Formatted Solidity has up to 120. So, by line, the source comes first and the opcodes step back.
- A panel can fill its workspace and go back, by a button and by a key. One that would get too little room opens as a tab instead of beside the others.
- *Variables* shows those of your contract before those of `forge-std`, and also works for simulated calls.

### 5. Help when stuck

- An import that is not found: which folder is empty or which remapping leads nowhere, and the command that helps, for you to run.
- A call to an address without code: that there is no contract at this address on this chain. Today it is only "EvmError: Revert".
- "Stack too deep", and a contract that is too large: what it means and what helps.
- *Copy for help* beside a failed build, a failed test and in *Settings*: versions, error, trace and test as text, without paths, addresses of nodes or keys. You see it before it is copied.
- Forms for a bug and for an idea on GitHub, which ask for the same.
- *Settings* looks for a newer version when you press a button, and only then. The app still sends nothing by itself.

## Version 0.3.0: answers before you ask, and audits that last

### 6. Tests while you type

- After a short pause in typing, the tests run on what is on screen, saved or not, in a copy of the project. The margin shows which ones fail. In a trial with 500 tests it took 0.35 seconds from a change to the result.
- Only in projects you trust, never for tests that reach the network, other programs or files, and with a switch to turn it off.

### 7. Audits that survive the next commit

- Mark the code as reviewed. After a change, the audit lists function by function what is the same, moved, changed, new or gone. It compares with the copy it kept, not with Git.
- All proofs run at once against the code as it is now. The report says what the fixes did: each proof before and after, and changes to the storage layout and the interface.
- *Mutation* can be limited to what has changed, and uses Solar, the fast compiler that comes with Foundry 1.11. In a trial with 199 changes it took 5 seconds instead of 20 and found the same. What no test noticed is checked once more with the compiler of the project.

## Version 0.4.0: practice

### 8. Challenges without a net

- A whole project with several flaws. You hand in findings, each with a test that proves it, and learn how many you found, what you missed, and which findings prove nothing.
- Contracts to write yourself: the tests are there, the contract is not.

### 9. What people lose money to

- *Experiments*: a request to sign as raw bytes, decoded, and simulated; the right address on the wrong chain; a look-alike address in your own history.
- *Bitcoin*: what a PSBT still lacks, who signs next, and why a spend is refused.

## Needs a person, not code

- A key to sign releases with.
- Somebody with an ARM computer who tries the aarch64 files.
- Somebody with Windows 11 who tries the AppImage under WSL 2. In the survey, 38 % of developers work on Windows, 31 % on macOS and 29 % on Linux.

## Left out on purpose

These are not planned. The first three can be done in the app's terminal, and the [user guide](guide.md#what-this-app-leaves-out) shows how.

- **Deployment to live networks**, with broadcasting, confirmations, source verification and key management. The app is a laboratory: its accounts and keys are public test keys, and it should never hold one that is worth something. `forge script` with a keystore or a hardware wallet does this well.
- **Version control.** There is no view for Git, no diff and no commit. Your editor and `git` do this better.
- **Installing dependencies.** It downloads code that later runs on your machine, which should be a deliberate step: `forge install` or `forge soldeer`.
- **Halmos.** Its code has not changed since August 2025, and fixes sent by others since then have not been taken in (checked in December 2026). *Symbolic* does this kind of check with Forge itself.
- **Forge's branch frontiers.** They are meant to show the branches a fuzzer has not reached. But the compiler turns `if (a == b)` into a subtraction, which Forge does not record, so just these are missing (tried with 1.10.1 and 1.11.0 in December 2026).
- **An EVM, a compiler or a fuzzer of our own,** on the graphics card or elsewhere. It might be faster, and would sometimes say something else than the tools you publish with.
- **Aderyn.** Its makers retired it in November 2026, and it cannot be installed any more. *Security* works with `forge lint` and Slither.
- **An async runtime in the core, Foundry's crates as libraries, and plugins with access to the backend.** The reasons are in [architecture.md](architecture.md#decisions).

## Later

- L2 message passing in *Networks*, and forks for the extra chains.
- Challenges that need several blocks or several chains.
- Marks beside `check_` functions and inherited tests in the editor.
- Somewhere to host updates. Delta updates work once it exists.
- Limits on the CPU and memory a plugin view may use.

## Known limits

- The attack surface in *Audit* sees only calls and storage writes of assembly, takes both sides of every branch, and knows a caller check only by its form.
- A decision in *Audit* is asked about again when its function has changed, but not when a modifier or a function that it calls has.
- Whether Echidna's calls succeeded is read from the lines that ran. Nothing can be said that way about functions written on one line, that can end early, that are inherited from another file, or whose end the optimizer shares with others. Medusa counts.
- Linux only. The aarch64 files are built and tested in a virtual display, and have not been tried on a real ARM computer.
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
