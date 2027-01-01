# Changelog

What has changed for users. What comes next is in the [roadmap](docs/roadmap.md).

## 0.2.0 (2027-01-01)

### Speed

The app should never make you wait longer than Foundry does. Running all tests, debugging one, repairing it, building and running all tests again took 17 seconds in a project of 100 contracts and 500 tests. Now it takes 1.8, and in a project of 5 contracts 1.3 instead of 4. (Measured in January 2027 with 24 threads, without the time for drawing.)

- After a look into the debugger, the next build no longer compiles every test again. Debug runs have a folder of the app's own, which begins as a copy of your build. The same goes for tests and gas reports under other compiler settings, unless a test could notice because it reads from `out/` or may start programs.
- The first build of a large project takes 2 seconds instead of 11, and `out/` is smaller. Syntax trees are no longer part of every build: *Architecture* and *Audit* ask the compiler for them when you look at them.
- The debugger opens at once on a failed test. Its run is recorded while you read what went wrong, and used only if nothing has changed since. Tests that start programs, use files or the environment, or reach a node are not run a second time for this.
- Results of large test runs are on screen in a fraction of the time. The app searched Forge's answer again from its end for every piece that arrived, and sent the calls of every test to the window. Now it reads each piece once, and fetches the calls of the test you select.
- After a build, only the contracts that have changed are read and drawn again. In the large project, the app's own process needs at most 160 MB instead of 650.
- *Architecture* says that a test *creates* a contract, where it said that it only refers to it. It also connects contracts whose names begin with a small letter, and those imported under another name.

### Glamsterdam

The upgrade begins on Ethereum's main network on 26 January 2027, and has begun on Sepolia and Hoodi. It changes what nearly everything costs. You can see now what it does to your contracts, and the old rules stay at hand. The user guide has a page on [network upgrades](docs/guide.md#network-upgrades).

- **Gas before and after.** *Gas → Compare* runs your tests with the same code under the rules of both sides of an upgrade, and lists what changes. `amsterdam` can also be chosen as *EVM version* in *Gas* and *Tests*. Compilers do not build for it yet, so your code runs as it is.
- *Node* starts Anvil with the new rules, also from a preset whose blocks have room for the largest contract. A fork runs under the rules its chain has at that block, even if your release of Foundry does not know the date. *Tests* says so if tests ran under older rules than the chain they forked.
- The debugger shows the gas for **new state**, which counts apart from now on: 97,920 for a storage slot, 183,600 for an account, and 1,530 for each byte of a contract's code. It also shows where such gas comes back, because what it paid for was undone.
- The new instructions `SLOTNUM`, `DUPN`, `SWAPN` and `EXCHANGE` work in *Bytecode*, the debugger and the playground, where there is an example. The opcode reference shows the rules you choose, and what is new in them.
- *Bytecode* and *Gas* know the new limits, 65,536 bytes for a contract and 131,072 for its init code. *Bytecode* also says what it costs to store a contract, before and after.
- Each transfer of ETH to another account is an event now, and shown with its amount. *Blocks* shows the new access list, and says why a block can use less gas than its transactions pay for.
- The experiments name the prices of both rules, and work under both.

### Room for the debugger

- **The source comes first.** By line, the debugger shows 80 characters of a line beside the tests, 92 when you open it from the editor, and 121 with the whole width, in a window of 1480 by 920 pixels. Before, these were 80, 41 and 67: the list of opcodes and the stack took the rest. They are in *Opcodes* now, one press away at the same step, and the stack is also a tab in *Lines*.
- **Any panel can fill its workspace**, with `Ctrl+Shift+M`, two presses on its tab, the button at the right end of its tabs, or from the command palette. The same brings the others back.
- A panel that would get too little room beside the others opens as a tab, and so does one that would leave them too little.
- **Variables of simulated calls.** *Debug* beside a function, a revert that you look into, a changed deployment, and a transaction that you edit and run again, which keeps its place in its block. Before, you had to send them first.
- *Variables* shows the state that your project declares before that of libraries. In a test, three variables of `forge-std` came first.
- Values are checked more strictly. The app compares Foundry's second run with the one on screen at every step, and no longer only the place and the gas at the current one, which can be the same although a value is not. If the runs part, it says after which instruction.

### Audits that go on after the next commit

- **Notes, questions and what you have read**, in the editor: `Alt+N`, `Alt+Q` and `Alt+R`. They belong to the code and not to a line, so they move with it. When a function changes, its mark no longer counts. *Audit → Reading* lists every function in scope with its mark, and all notes and questions. A note can become a finding.
- **What has changed**, function by function, in *Audit → Changes*: changed, new, gone or moved, with the lines that differ, the functions that run it and the findings about it. The audit keeps the version to compare with itself, or takes one from a folder, so no Git is needed. It also lists changes to the storage layout that would break the upgrade of a proxy, and to what can be called.
- **All proofs at once** against the code as it is now, each with what it showed before. The report says what the fixes did, and names changes that no finding is about.
- The audit and its report name the commit under review.
- *Mutation* can show only what has changed since the version that the audit keeps, and can compile with Solar, which comes with Foundry. In trials that took a quarter to a third of the time and missed the same changes. Solar is experimental, so it is your choice, and one press repeats the run with the compiler of the project.
- Version 0.1.0 of the app refuses an audit with notes, marks or a commit in it, as it would lose them.

### Right answers

- **No outside service is asked about your contracts.** To read the variables of a transaction on a public network or a fork of one, 0.1.0 let Foundry look up every contract that is not in the project at sourcify.dev. So that service could see which addresses you were looking at, although the app says that it uses the network for other things only. This lookup is switched off now.
- **A project cannot have Slither run its programs.** Its `slither.config.json` can name a command to run before the analysis, or a compiler of its own. Slither ran it, and the question whether you trust the project did not mention it. Now only the settings that limit the findings are used. This concerns 0.1.0 if Slither is installed.
- Code that is nested very deeply, such as 120 `else if` in a row, no longer ends a build, *Audit* or *Architecture* with "recursion limit exceeded".
- A source file made to slow the app down no longer does.
- **The attack surface knows helpers.** A function that is guarded by `require(_isAuthorized(onBehalf))`, or by another helper that answers yes or no, was shown as open to *Anyone*. Now the app reads the helper and names what it looks at. A helper that only keeps some accounts out no longer counts as a guard.
- **The attack surface names what a function relies on**, such as a price oracle. Calls that only read were left out without a word.
- **A project cannot hide findings any more.** Its settings and comments can keep `forge lint` and Slither from reporting something, and the app showed what was left as if it were everything. *Security* now lists what was silenced in a tab of its own, and the audit and its report say how much that is.
- A contract that Forge compiles more than once, with several compilers or settings for some files, is listed once. In one real project 85 contracts made 137 entries. The debugger uses the version that ran.
- Files of the same name can be told apart in *Audit* and *Security*.
- **The steps in the debugger add up.** With what is paid before the first one, which is now stated, they give exactly the gas on the receipt. Before, a contract that creates another one paid 0 for it, and two things were left out: storing the code of a new contract, and the gas that a failed call burns. In tests, what Forge charges for a call as a transaction of its own now stands beside that call.
- *Deploy* and *Send* leave room for gas only up to what a block holds. A contract that needs more than that is refused with the reason.
- *Audit* keeps a decision with the code it was made about, and no longer with a line. Before, after an edit "not a flaw" could pass to another finding of the same kind in the file, and the audit could then say that nothing was left to decide. When the function around it has changed, the app asks again; *Still not a flaw* and *It still holds* confirm a decision for the code as it is now. **With 0.1.0 only the line was noted, so you are asked once about everything you have set aside or accepted.**
- A test that passed says so if it tested nothing. Forge passes an invariant also if every one of its calls reverted. Such a test is now marked *Tested nothing* in *Tests*, *Seed sweep*, *Campaigns* and the editor, and counted on the dashboard and in saved results. If only some functions never succeeded, they are named.
- *Medusa and Echidna* say so, too. Of Medusa's runs, the app shows the functions of which no call succeeded, and with what they reverted. Echidna does not report how calls ended, so there the app goes by the lines that ran, and says "probably".
- *Medusa and Echidna* look for failed asserts also in a contract that has a property. Before, such a run ended with "a form this app does not know".
- *Symbolic* says what to look for when every path reverts before an assertion.
- *Delete corpus* waits for *Minimise corpus*. Before, the two could get in each other's way.

## 0.1.0 (2026-12-29)

The first public release. What follows says what changed while the app had no users but its author, so "before" means versions that were never published.

### Safety

- A project that the app did not make runs nothing until you say that you trust it. The question names what its settings ask for beyond the usual, and is put again when they ask for more. Cast is kept out of such a project, too, because some of its commands compile.
- The question of trust also names compiler adapters, compilers for some paths only, symbolic solvers, a fork cache outside the project, and comments in the source that give tests more than the settings do. Each of these could run a program or write outside the project without being named. You may be asked again about a project you trusted.
- What was asked about is what runs. Before, if you opened another project while a build or test of the last one was starting, its later steps could run in the new one before you had been asked about it.
- The question of trust is not put again after each build of a large project, and in one with very many files there is one answer that stays. The check takes well under a second also beside a Rust build and `node_modules`.
- *Force rebuild* and `forge clean` are refused if the project's settings would make Forge empty a folder outside the project, or the project's own sources. The question of trust lists such folders.
- A node that the app did not start is marked with its chain, and the app asks before anything is sent to it or signed by it.
- Names that come from a plugin are marked and have the address beside them. Your project's ABIs come before a plugin's. Plugins with invisible or direction-changing characters in their texts do not load.
- Git settings that a downloaded folder brings along no longer make Git run programs during a build.
- The addresses of nodes and forks are no longer visible in the arguments of running programs. Saved settings can be read by your user only.
- The terminal asks for trust before it opens in a project. If you say no, it can open in your home folder.
- A project's `.env` can no longer quietly change how programs start, such as through `PATH`, `LD_*` or `GIT_*`. The question of trust names such variables, and the app sets its own values first.
- **Plugins are off until you enable them once, also those you already have**, unless you had enabled their views. The question lists what a plugin adds. Before, its commands, lessons and names were used at once. Changing its files turns it off again.
- Plugin views start only when you press a button.

### Correctness

- *Problems*, the status bar, the dashboard and *Medusa and Echidna* say how the last build ended: not built yet in this session, building, built and when, compiler errors, or failed and why. Before, "No errors" also stood there when nothing had been built, Foundry was missing or `foundry.toml` could not be read.
- A test that has begun to fail is shown after the run. Before, the one on screen stayed, also if it was only skipped.
- A folder is suggested for the first project, so *Create* works at once.
- An error message stays until you dismiss it, and other messages do not close while you read them. *Problems → Messages* lists the last 50 with their time.
- *Run tests* in the editor saves the file and runs its tests. Before, it only opened the *Tests* panel.
- *Output* leaves out the short runs in which the app asks Forge for its settings, unless one failed.
- *Node log* shows the requests to the node with Foundry 1.11, too. That release lists them only when asked.
- Saving a file without Foundry installed says that Foundry is missing, and no longer that you have not trusted the project.
- The window no longer stops when a command prints a lot. With *Output* in front, building a project with thousands of lint findings could block it for minutes, on every save. Output and the node's log are now passed on in batches, and say how many earlier lines are not shown.
- The Bitcoin chain starts again after the app was killed or has crashed. Bitcoin and Anvil nodes now end with the app, however it ends, and a second window no longer interferes with the first one's chain.
- Saving a source file can no longer leave half of it if the app or the computer stops at that moment.
- The explorer shows files whose names begin with a dot. Searching in files still leaves them out. A hidden folder with more than 1,000 files, such as a Python environment, is named but not listed.
- A panel or a debugger run that opens no longer takes the keyboard away from an open dialog. What you typed into the command palette at that moment was lost.
- *Stop* in *Medusa and Echidna* no longer stops a Slither run that happens to be going on.
- Leaving the debugger, or the project, also ends a session for variables that is only about to start. Before, it could go on unseen and take the place of the next one.
- Builds no longer run Forge's linter, whose findings were not shown there. *Security* and the editor still ask for them. In a project that lets warnings fail a build (`deny`), nothing changes.
- Replays, comparisons and *Modify and re-run* run in the original's exact place in its block, with its time and fees. Before, they ran on the state of the block before, and an unchanged replay could fail where the original had succeeded.
- An answer of Forge in a form the app does not know is an error, and never "nothing found".
- A function that is known only by its selector is shown with the address, and no longer under the name of a contract that happens to have the same function.
- A failure deep inside a long trace stays visible in the debugger: a test keeps the calls that led to it, and a transaction or a simulated call that failed shows its end instead of its start.
- The debugger and *Compare* show the source of constructors and name them with their arguments, such as `new Vault(1 ether)`. A contract that a test creates is no longer shown as `vm.deployCode`. *Bytecode* shows source for creation code.
- The source stays on screen while the compiler's own instructions run, in grey, also in *Compare*. Before, it gave way to "No source line" at about a third of the steps.
- Another call of the same fuzz test, chosen in the debugger, belongs to the same run. Before, the test ran again with other inputs.
- The debugger keeps the tab you have chosen (*Memory*, *Storage*, …) from one run to the next.
- The debugger hears the keyboard as soon as it opens, unless you are writing somewhere.
- A result of Medusa or Echidna opens in your contract, at the call that broke the property. Before, it opened at the end of the app's own test, without source. Calls keep their names where memory was too large to record.
- Where the optimizer lets two alike `require` statements share code, the debugger shows the one that failed, and no longer the other.
- Storage behind a proxy has names. Transactions, the debugger and *Compare* take them from the code that worked on it, and show it when two contracts use one slot for different variables. *Storage* follows the pointer of an ERC-1967 proxy or beacon, also at earlier blocks.
- Deployments with the same name are told apart by their address. A name you give by attaching a contract is no longer replaced, and experiment files keep it; older versions of the app cannot open a file that has one.
- Balances and storage changed without mining a block are shown at once in every panel.
- Saved gas baselines of two projects with long, similar paths are no longer mixed up. Older ones that may belong to another project say so.
- Gas baselines record which Forge measured them, and say so if yours is another release.
- After a new mutation run, changes marked as equivalent no longer count as missed for a moment.
- A finding taken over from a scanner starts with the scanner's severity. Before, it was always Medium.
- *Security* opens with the worst finding, and no longer with the first one by file name.
- Times follow the clock of your system. In the packaged app they could be an hour off where the rules have changed in recent years, as in Morocco.
- *Add to audit* on the same result of a test or fuzzer no longer makes a second finding.
- What an audit report says goes through the same cleaning as other saved results: no remote URLs, known keys or home folder.
- Version checks have a time limit, and *Cancel* always returns.
- The DeFi lab waits for the figures of the newest block before its buttons act on them.

### New

- A panel opens where you are, beside the one you came from. A failing test, its debugger and its code stand side by side in one workspace. A panel that moves keeps what it holds: a terminal its shell, the editor its cursor, a form what was typed.
- *Editor*: marks beside each test run or debug it and show how it ended. `Ctrl+P` opens a file by parts of its path, and `Alt+←` and `Alt+→` go back and forward after a jump.
- A finding from Medusa or Echidna, or from a failing fuzz or invariant test, comes with a test that proves it. The audit's report contains the proofs, the versions of the tools and the compiler's settings.
- A new proof can start from the set-up of one of your test contracts.
- The size of text can be set, from 90 to 175 %, also by keyboard.
- The app can be used by keyboard throughout: dialogs keep the focus and close with `Escape`, `Escape` and `Tab` leave the editor, `F6` goes from panel to panel, and dividers move with the arrow keys. A screen reader hears how builds and tests ended, and the command palette properly.
- The command palette also runs all tests, starts and stops the node, formats the open file, and opens recent projects.
- The debugger goes from source line to source line: next line, into, out, and the same backwards, with F10 and F11. A test of 2,245 single steps has 20 such lines. *Opcodes* brings back the single steps. Code in `lib/` is passed over unless you tick *Libraries too*.
- Variables in the debugger: local ones and state, by name, with type and value, structs and the touched entries of mappings included. They work for tests and for mined transactions of the open project. Where the optimizer makes values unreliable the app says so, and a test can be run without it.
- Breakpoints in the debugger: press a line number. *Continue* (F8) runs to the next one, forwards or back, and `Ctrl` with a press on a line number runs to that line.
- *Security* and *Audit* share one list. A finding says whether it is in the audit or set aside as no flaw, in both places, and the audit lists what scanners report and nobody has decided on, Slither's findings included. Before, each panel scanned for itself and knew nothing of the other.
- *Docs* shows the user guide, with the pages on installing the app and on writing plugins, and its links work. Before, the app and the guide each had a text of their own.
- *Tests → Medusa and Echidna*: two fuzzers that you may have installed. A property they break becomes a Foundry test you can keep and step through.
- *Coverage* marks lines where a branch never ran, and says which.
- Results of tests, coverage and mutation can be saved to `reports/`, without remote addresses and known keys.
- *Mutation*: a missed change can be marked as equivalent. It then leaves the score until its function changes.
- *Settings* warns when forge, cast, anvil and chisel are of different releases, and the terminal uses the Foundry chosen there.
- *Bitcoin*: a private chain with your own Bitcoin Core, a transaction builder, a Script stepper, and *Locks* for multisig, timelocks, hash locks and Taproot.
- *Learn*: experiments on foundations, Bitcoin, Ethereum in depth, smart accounts and rollups, and 19 challenges on contracts and Bitcoin scripts.
- *Test → Audit*: an audit from scope to report, with a test that proves each finding.

### For publishing

- The app's identifier is `io.github.1618-ossama.foundry-studio`, and with it the name of its data folder. Whoever used it before the first release can rename `~/.local/share/dev.foundrystudio.app` to `~/.local/share/io.github.1618-ossama.foundry-studio`.
- `SECURITY.md`, `CONTRIBUTING.md`, and a weekly check of the dependencies. Plugin panels are marked as experimental. DOMPurify is updated to 3.5.2.

### Removed

- Aderyn. Its makers retired it in November 2026, and it cannot be installed any more. A copy you have is no longer used; Slither still is.

### Packages

- Tested with Medusa 1.6.0 as well as 1.5.1.
- Tested with Foundry 1.11.0, which the `-full` package brings along. 1.10 still works.
- The third-party notices include the licences of vendored code and, in the `-full` package, of everything inside the bundled Foundry.
- Every file of a release is built twice and has to come out identical.
