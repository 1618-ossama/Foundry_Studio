# Architecture

```
┌──────────────── ui/  React + TypeScript ────────────────┐
│ panels/*  ──►  store.ts  ◄──  lib/ (evm, abi, chain…)   │
└───────────────┬─────────────────────────▲───────────────┘
        call(method, params)        events (topic, payload)
┌───────────────▼─────────────────────────┴───────────────┐
│ transport:  src-tauri (IPC)   or   crates/devserver     │
├─────────────────────────────────────────────────────────┤
│ crates/core   Studio::call                              │
│ process · toolchain · anvil · forge · artifacts · pty   │
└───────────────┬─────────────────────────────────────────┘
        forge   cast   anvil   chisel   (child processes)
```

- **`crates/core`** is the whole backend and knows nothing about Tauri. One entry point, `Studio::call(method, params)`, and one event sink. It starts processes, streams their output, reads artifacts and guards the file system.
- **`src-tauri`** is a thin shell that maps that entry point onto Tauri IPC, and adds the window, the folder dialog and the scheme plugin views load from.
- **`crates/devserver`** maps it onto loopback HTTP for browser development and tests. It is not in the AppImage.
- **`ui`** holds all presentation and all analysis of EVM data. Panels do not render each other; they hand over through the store (`openTx`, `debug`, `openFile`).

## Data flow

1. A panel calls, for example, `forge.test`. The backend runs `forge test --json`, streams `job:start`, `job:lines` and `job:exit` events, and returns parsed JSON.
2. A poller watches the node and emits `chain:head` when the head **hash** changes, so reorgs and snapshot reverts are seen as well as new blocks. Panels refresh on that. What changes without a block, such as a balance set by hand, raises `chainVersion`; `useChainState` watches both.
3. The debugger asks Anvil for `structLogs`, reconstructs call contexts (whose code, whose storage) and maps program counters to source through solc's source maps: the runtime map for calls, the creation map for constructors.
4. What a recorded run shows comes from the run, not from the chain as it is now. Whose variables a storage slot holds, for example, follows from the code that worked on it, so a proxy upgraded since still reads correctly. Only *Storage*, which shows the present, follows the proxy's pointer.

## The modules of the core

| Modules | Task |
|---|---|
| `lib`, `error`, `process`, `toolchain`, `store` | The one entry point, errors, child processes, finding the tools, small documents on disk |
| `project`, `artifacts`, `lsp`, `pty` | Files, compiler output, the language server, terminals |
| `forge`, `lint`, `results`, `campaign`, `symbolic`, `mutate`, `debug`, `vars` | Building and every way of testing, opcode traces, and variables by name |
| `aside`, `syntax` | Folders for runs that would spoil the project's build, and syntax trees from the compiler itself |
| `fuzzers`, `medusa`, `echidna` | Fuzzers that are not part of Foundry, on a build that Forge made |
| `anvil`, `networks`, `rpc`, `fork` | The node, extra chains, requests, and which rules a fork runs under and what goes wrong with one |
| `trust`, `attached` | What needs the user's word: running a project, sending to a node the app did not start |
| `surface`, `audit`, `analysers`, `challenge` | The attack surface, audits, Slither, judging challenges |
| `bitcoin`, `script` | The private Bitcoin chain, and the Script interpreter |
| `experiment`, `report` | Files that are handed on |
| `plugins`, `notices` | Plugins, and the licence texts in the package |

## Things that are easy to get wrong

These all caused real bugs, and each has a test.

- **Source indices belong to one compiler run.** Incremental builds leave artifacts from several runs, whose indices overlap. `contracts.list` therefore returns `builds`, and each contract says which one it came from.
- **Forge rewrites tests before compiling** (`new X()` goes through a helper), so the offsets in its artifacts do not match the file. `originalOffset` maps them back; compiler errors take their position from the formatted message, which forge corrects. Syntax trees are of the files as they are written.
- **No run may give the next build work.** Forge compiles again what it finds compiled in another way, and `forge test --debug` makes it forget every test that was built without the full input of the compiler (`enable_debug_build_info` in its source). So whatever compiles passes `OUTPUTS`, and debug runs and runs under other compiler settings happen in a place of their own (`aside.rs`). That place is filled from the project's build: the artifacts, and Forge's cache file with the folders adapted, or Forge would start anew. A test that looks into `out/` has to find what its run was compiled to, so then it stays in the project. The tests that begin with `no_run_gives_the_next_build_work` hold every kind of run to this, and `tests/speed.rs` times the app against Forge alone.
- **What has been read is not read again.** `contracts.list` is asked for after every build and run. `Kept` holds each artifact until its file changes, and the page names what it has by key (`lib/built.ts`), so only the rest is sent, and unchanged contracts stay the same objects. A view that depends on `contracts` is drawn anew only if something is different.
- **Syntax trees are expensive.** In the artifacts they made builds more than four times slower. `syntax.rs` asks the compiler itself, without any code, for the files that are wanted; where that is not possible, such as for files outside the project, Forge builds them in a place of their own. Ask only for what is on screen (`shown` in the store).
- **A run that nobody has asked for yet must not be wrong, and must not be noticed.** `forge.debug` with `early` keeps the answer, and hands it out only if every source and setting has the same time as then. It does not wait for its turn, is refused with a fork, and is left out of the list of programs. The page does not ask for it if the test did anything that outlasts it (`reachesOutside`).
- **Forge's answer can be one line of many megabytes.** `pump` looks for line breaks only in what is new. Traces are nearly all of that answer, so `results.rs` sets them apart, and a view asks for those of one test.
- **An address does not identify a contract.** Local chains hand out the same addresses after every restart. `identify` goes by runtime code.
- **Names are scoped.** `labels` in the store describes the connected chain only. Test traces bring their own through `LabelScope`.
- **Traces explode.** With memory, a loop over 200 array items is a 200 MB trace. `traceTx` and `traceCall` cap the size and report what was left out. A failed run keeps its end; steps after missing ones carry `gap` and `usedBefore`, and nothing may be concluded across a gap.
- **Costs come from the gas that is left.** What nodes and Forge record as the cost of a step leaves out what the end of a call costs, and Forge records 0 in a frame that has paid for new state. So `analyzeTrace` in `lib/evm.ts` goes by the gas before each step, in all open frames and in what the transaction has apart for new state (the reservoir of EIP-8037). Before and after the steps it goes by the receipt. The total can fall. For a trace without its middle, the core says what each waiting caller had left (`kept`). `evm.test.ts` has real traces of both rules and both kinds of recorder.
- **An upgrade is described once**, in `ui/src/lib/upgrades.json`, which the page reads through `upgrades.ts` and the core in `fork.rs`. It has the names of the tools, the dates that a release of Foundry may not know, limits, prices, and changed lines of the opcode table. For the next one, add an entry and run the browser tests with `HARDFORK=<name>`; what they stumble over are texts and labs with prices in them. `experimental` goes once compilers build for it.
- **A source map is not a list of lines.** The optimizer moves single instructions to other lines and merges alike ends of unrelated functions, which then map to only one of them. `dbg-lines.ts` therefore judges instructions in runs, and lets a line come again only if an instruction runs again. `debugtest.mjs` checks the order of lines under three compiler settings; Forge's own debugger (`forge test --debug`, commands on standard input) is the reference.
- **A project can silence its scanners.** `lint.rs` and `analysers.rs` therefore ask twice where a project has settings or comments for that: as it wants, and for everything. The difference is marked. `forge lint` has no switch for comments, so it gets a copy of the sources in which the comments have another name of the same length, with everything else beside it as links.
- **A contract can be compiled more than once**, by several compilers or with settings that are only for some files. `contracts.list` has each once, as the project's general settings make it, and the rest under `others`. Look a contract up by name in `contracts`, and by its code in `shared.compiled()`.
- **Variables come from a second run.** `vars.rs` keeps one session of Foundry's debugger open (`forge test --debug`, `cast run --debug`, `cast call --debug`, commands on standard input) while a run is on screen. The dump that the app records holds no names, and the debugger cannot read one. So the seed of random inputs is fixed for both runs, and a session begins with the pc and the top of the stack at every step on screen, which takes 4 µs each. Whatever a run reads from outside passes there, so from the first difference on the UI shows no value. Equal pc and gas prove nothing: a call under another base fee has both. It asks only at steps that belong to a line: at the end of a function the stack holds other things in the places of variables. `cast` compiles into the app's own folder, because its output would replace the project's. `cast call` starts at the end of a block and cannot be told a base fee or a random number. For a call in the place of a transaction it therefore gets that transaction's own block, and what the later ones in it changed is undone by overrides (`undo` in `dbg-vars-model.ts`, from `prestateTracer` diffs). `Vars` gives one session the turn, by an id that the interface chooses. The turn is claimed before anything slow and looked at again once the program runs, so a stop, a new session or another project also ends one that is only on its way.
- **A replay belongs in the original's place.** `placeOf` gives block, index, fees and lists; without the fees the node takes the base fee for zero. `doubtAbout` repeats the original unchanged, because some nodes ignore the index.
- **A selector is not an identity.** A function found only by its selector is a guess: `decodeCallAt` says so, and no contract is claimed.
- **A plugin's word is not the user's.** Nothing of a plugin is used before it is enabled as it is now. Its names carry a mark and come after the project's.
- **Output explodes, too.** Forge prints one JSON line for each lint finding, and a busy node logs thousands of lines a second. `Studio::report` passes output on at most every 60 ms and of a flood only the end; the page keeps 2,000 lines and draws them as one text, not as elements. What the caller of a program gets is always whole. `flood.mjs` measures how long the page is silent.
- **A build does not lint.** Forge would, on every build, and nobody reads it there. Only where `deny` lets warnings fail a build is it left on, because it is then part of the result.
- **Only a user action may start a node.** An effect that calls `ensureNode` restarts the node the user just stopped.
- **The language server must never hear of a save.** It would run the compiler named in `foundry.toml` without anyone pressing Build.
- **Scanners report in one place.** `scan-state.ts` holds what `forge lint` and Slither found, for *Security* and *Audit* alike. Whether something is decided is never stored there: `decisions` in `audit-model.ts` looks for it in the audit.
- **A line number does not identify code.** After an edit, another finding of the same kind can stand on the line. So each finding and each issue has an anchor (`places` in `lib/solidity.ts`): its function, a hash of that function without comments and spaces, and the code of the line. That something is harmless counts only while the function is the same. In every other case it is asked again, and nothing is dropped on the way: `undecided` has it in one of its two lists.
- **What is read is a piece of a file.** `units` in `lib/solidity.ts` cuts a file into functions, modifiers and what is left of each contract, and every line belongs to exactly one piece. What was read is kept as a hash of the piece, the same as in an anchor, so that a mark counts only for the code it was made for. `compare` in `audit-changes.ts` pairs the pieces of two versions by file and name, then by name, then by code, and never guesses between two that would do.
- **An older app must not lose what it does not know.** It reads a file field by field and writes back only those. So `print` in `audit-model.ts` gives the audit another version number as soon as it holds something new, and the older app refuses it.
- **A pass can be empty.** Forge, Medusa and Echidna say that a rule held if every call reverted. `untested` in `tests-model.ts` and `untried` in `tests-fuzzers-model.ts` know that, and whatever shows a result has to ask them. In Forge's figures, the calls of a function include those that `vm.assume` turned away, the calls of the whole campaign do not. Echidna's coverage counts a line as soon as it was begun, so a call that got to the last statement need not have succeeded, but one that succeeded got there.
- **An audit must not reassure wrongly.** `surface.rs` calls a function restricted only for conditions that let certain callers in. A balance check, a payment that names the caller, or a blocklist is not access control.
- **A challenge is judged in a copy.** `challenge.rs` takes only the player's Solidity files there, next to the original contract or the original checks. An exploit has to fail because of the fix: if even the setup fails, the contract is broken, not safe.
- **The Script interpreter must agree with Bitcoin Core, oddities included.** `script.rs` is held to Core's own vectors in `tests/data/bitcoin`, by exact error name, and the tests count the cases.
- **Trust is asked for in one place.** `Studio::call` refuses every method in `trust.rs::runs_project` for a project that is not trusted. A new method that runs project code has to be added there, and to the list in `tests/trust.rs`. Settings that cannot be read count as dangerous. From there on, `project::hold` ties the thread to the project that was judged: `project_root()` stays the same for the whole request, whatever is opened meanwhile. A thread that a request starts, and that runs programs, has to hold it as well, as `forge_lint` does.
- **`forge config` does not tell everything.** Comments in any source file (`forge-config:`, `@custom:halmos`) can name a program to run as solver, or folders to write to. `inline_powers` reads all files of the project for them, and remembers a file by inode and time of change, which a project cannot set. No folder is left out by its name, as any file can be imported from anywhere; a file is left out if its first bytes cannot begin Solidity. Above 200,000 files or 2 GB the answer is one power that does not depend on what was found by then, or trust would come and go. With each new release of Foundry, look for new settings that name a program or a path: `powers_of` has to know them.
- **Forge deletes what the settings name.** `forge clean`, and anything with `--force`, empties `out`, the corpus and other folders wherever they are. `Studio::refuse_to_empty` stands before each such call; `tests/trust.rs` holds its list against the real Forge.
- **A node the app did not start may hold real money.** `attached.rs` refuses whatever sends or signs on it until the user confirms. A test node is known by its client, never by its chain id. Who answers is asked before every send; a different client name alone is no other node, because providers have several behind one address. A new way to send has to go through `may_send`; a Cast command that is not known to only read is asked about.
- **A fuzzer is asked to finish, not killed.** What it found is only reported at the end, so `run_job` with `Gently` interrupts it and kills it after a grace period. The interrupt is restored for the child first: an app started in the background by a script would otherwise pass on that it is ignored.
- **Slither does not read the project's settings itself.** They can name a command that it runs first, or a compiler. `settings` in `analysers.rs` hands on only what is known to be harmless, so a new setting of Slither has no effect until somebody has looked at it.
- **Anybody may have written the source.** Whatever reads it has to take time in proportion to its length: `lib/solidity.ts` has a test for that. Syntax trees can be as deep as the longest chain of `else if`, so what goes down one does that in `syntax::with_room`.
- **Fuzzers do not compile, and do not run in the project.** `build_for_fuzzer` has Forge build into a scratch folder that both read through crytic-compile. Left to themselves they scatter files, start Slither, and take `ffi` from the project. What they print is checked for its form: a sequence that cannot be matched is an error, never a guess.
- **Results are handed on.** `report.rs` writes `reports/`: new files only, never through a link, and after removing remote URLs, known secrets and home paths. Anything else that writes results for others should go through it.
- **"Nothing found" must not mean "nothing understood".** Answers of Forge are checked for their form, and an unknown one is an error.
- **What is read from disk can be older than what is on screen.** `audit-state.ts` drops a read if anything was changed while it was under way.
- **A project chooses paths.** `corpus_dir` and similar settings can point anywhere, so whatever deletes files goes through `Studio::delete`, which stays inside the project.
- **Servers end with the app.** Anvil and `bitcoind` start through `process.rs::spawn_tied`, so the system ends them even if the app is killed. That signal is tied to the *thread* that started a program, not to the app, hence one lasting thread for all of them. A Bitcoin node that is left over nevertheless is ended at the next start, but only if its arguments show that the app started it. `bitcoin.lock` keeps two windows off the same chain.
- **A `.env` is loaded by Foundry, not by the app.** Foundry leaves alone what is set already, so `env_guard` sets first whatever the file names that could change how a program starts. A new way of starting Foundry in a project has to use it, too.
- **There is one of each panel.** `docks.tsx` draws each into an element of its own (a portal), and the docks only pass that element on. So a panel moves without being built again, and must not take its size or place for granted: the browser forgets how far something was scrolled when it moves, xterm draws nothing while it is off screen, and an `iframe` loads anew. Layouts carry the time they were saved, and of two that claim a panel the later one has it. A workspace that one panel fills is saved as if all were there, and the app starts like that.
- **The browser engine's clock may be wrong.** The package brings time zone data as old as its base. `zone.rs` asks the system for every change up to 2100, and `format.ts` goes by that.
- **There is one manual.** `docs-topics.ts` cuts `docs/guide.md` into the pages of the *Docs* panel, one for each `###`, and adds `install.md` and `plugins.md`. A page belongs to the panel that has the same title. Links between them work on GitHub and in the app.
- **Source files are written beside and renamed** (`project.rs::replace`), so a crash or a full disk leaves the old text whole.
- **Terminal I/O is non-blocking.** A blocking write to a program that ignores its input can hang even after the program is gone.

## Decisions

| Decision | Why | Cost |
|---|---|---|
| Tauri rather than Electron | Smaller download, Rust process handling, narrow IPC surface | WebKitGTK is less uniform than Chromium |
| Drive Foundry's CLIs and Anvil's RPC, rather than linking its crates | Works with whichever version the user has; its crates have no stable API | JSON output can change between releases; integration tests run the real tools to catch it |
| A single `call` method instead of many Tauri commands | The same backend runs under Tauri, HTTP and tests; one place to audit | Parameters are typed by serde and TypeScript separately |
| Threads, no async runtime in the core | Work is a handful of blocking processes and requests | Not suited to thousands of connections, which it never has |
| ABI and trace decoding in the UI (viem) | Interactive views need instant re-decoding | Large traces are held in the webview |
| Terminals and panels start when first shown | Startup costs nothing for tabs nobody opens | A panel's first opening is slower than later ones |
| Plugin views are code in a sandboxed frame with its own scheme and CSP; commands, lessons and decoders are data | A plugin can add panels without reaching the app, files or network | Containment relies on the browser engine |
| The packaged window has a dead proxy | Assets and IPC need no network, and it stops what no CSP covers, such as `preconnect` in a plugin view | The web page itself can never load anything remote |
| `forge lsp` for the editor, spoken by a small client of our own | Works offline with the user's Foundry | It lints on save by running the project's compiler, so the core drops every save notification |
| Labs ship precompiled (`ui/src/lab/artifacts.json`) | Works offline and without solc | Must be regenerated with `scripts/build-lab.mjs`, or `scripts/build-bridge.mjs` for the bridge, after editing the samples |
| AppImage built on Ubuntu 22.04 in a container | Older glibc means wider compatibility; the host needs no headers | First build downloads the image |
| Bundled Foundry is optional and lowest priority | Users keep control of their toolchain version | Two artifacts to publish |

## Process handling

Children run in their own process group, so cancelling a build also stops the compiler it spawned. The AppImage runtime sets `LD_LIBRARY_PATH` and similar variables that would break Foundry and the user's shell, so `scrub_appimage_env` removes every path pointing into the image before anything is started.

## Reproducibility

Rust and npm dependencies are locked. Node, rustup, Foundry and the AppImage tools are pinned and checked against SHA-256 hashes, the Ubuntu base image by digest, and on x86-64 the apt packages by the date of an Ubuntu snapshot. The release workflow builds every file it publishes twice, from the same build image on the same machine, and requires the two to be identical byte for byte before signing (`scripts/verify-reproducible.sh --against`). Builds on other machines or from another build image are not compared.

## Tests

| Layer | Where | Runs |
|---|---|---|
| Core | `crates/core/tests/foundry.rs` | Real forge, cast, anvil and chisel |
| Speed | `crates/core/tests/speed.rs` | The app and Forge alone, in turns on the same project |
| EVM library and models | `ui/src/**/*.test.ts` | Vitest, against real compiled artifacts |
| Sample projects | `scripts/test-samples.sh` | `forge test` |
| Panels | `ui/e2e/*.mjs`, run by `ui/e2e/run.mjs` | Chromium against the real backend and Foundry, with expected values worked out independently |
| Packaged app | `scripts/test-appimage.sh` | The AppImage itself, driven through WebKitWebDriver on a virtual display |
