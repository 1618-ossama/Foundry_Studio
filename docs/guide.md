# User guide

This is the manual of Foundry Studio. The app shows the same text in *Develop → Docs*, one page for each heading, and turns to the page of the panel you open.

[Start](#start) · [Develop](#develop) · [Observe](#observe) · [Simulate](#simulate) · [Test](#test) · [Bitcoin](#bitcoin) · [Learn](#learn) · [Plugins](#plugins) · [Cheat sheets](#cheat-sheets) · [Reference](#reference)

To install the app and to solve problems with it, see [Install, configure, troubleshoot](install.md).

## Start

### Dashboard

Foundry Studio runs the real Foundry tools (forge, cast, anvil, chisel) on your machine. The rail on the left switches between six workspaces, each with its own layout:

| Workspace | Keys | For |
|---|---|---|
| Develop | `Ctrl+1` | Write, compile, deploy, interact |
| Observe | `Ctrl+2` | Blocks, transactions, opcodes, storage, comparisons, notebook |
| Simulate | `Ctrl+3` | Anvil control, several chains, DeFi models |
| Test | `Ctrl+4` | Tests, fuzzing, symbolic and mutation testing, gas, coverage, security, audits |
| Bitcoin | `Ctrl+5` | A private Bitcoin chain, with your own Bitcoin Core |
| Learn | `Ctrl+6` | Experiments and challenges |

**A panel opens where you are.** Debug a failing test in *Test*, and the debugger opens beside it, then the code beside that. Where one of them would get too little room, it becomes a tab. There is one of each panel, so it leaves the place it had, and it takes along what it holds: a terminal its shell, the editor its cursor, the debugger its step. Only the frame of a plugin view starts anew.

**One panel for the whole workspace.** `Ctrl+Shift+M`, two presses on its tab or the button at the right end of its tabs let a panel fill the workspace. The same brings the others back as they were, and so does opening one of them. The app always starts with all of them.

Drag tabs to rearrange, split or float panels; the layout is remembered. `Ctrl+K` opens any panel by name. *Reset … layout* there brings the panels of a workspace home. It also runs all tests, starts and stops the node, formats the open file, and opens or closes projects.

**By keyboard.** What you open has the keyboard. `F6` goes round the panels on screen, the rail and the top bar. Dialogs keep it: `Tab` stays inside, `Escape` closes, and you are back where you were. The divider of a split view moves with the arrow keys. All keys are listed under [Keyboard shortcuts](#keyboard-shortcuts).

**Five-minute tour**

1. **Create a project.** On the Dashboard, pick the *Starter* sample and choose a folder. It builds straight away. Or open a folder that has a `foundry.toml`.
2. **Start a node.** *Start Anvil*, top right. You get ten funded accounts, named Alice, Bob and so on.
3. **Deploy and call.** In *Contracts*, choose `Vault` and deploy it. Open `deposit`, enter a value such as `1 ether`, and send.
4. **Look inside.** Open the transaction, then *Debug opcodes*. Go from line to line with the arrow keys. Or switch to *Opcodes*, choose "Storage write" and jump to where the balance changes; the Solidity line follows along.
5. **Test it.** *Test → Run tests*. Then edit `src/Vault.sol` to break something, save, run again, and open the failing test for its counterexample and trace.

Without a project, the built-in lab contracts and the local node still work.

### Projects from others

A project that this app did not make runs nothing until you say that you trust it. Reading and editing always work. *Not trusted* beside the project's name puts the question again.

The question lists what the project asks for beyond the usual:

- `ffi`, which lets tests run any program
- a compiler or symbolic solver of its own
- files to write, and folders that Forge would empty
- comments in the source that give tests more than the settings do
- Git settings that run programs
- variables in its `.env` that can change how programs start

If it asks for something new later, you are asked again. Trust is all or nothing: a trusted project can do whatever its code can. [Install, configure, troubleshoot](install.md) says more about what the app protects and what it does not.

### What this app leaves out

Foundry Studio is a laboratory. It does not do the following, on purpose, and none of it is planned. The [terminal](#terminal) does all of it.

| Left out | Why | In the terminal |
|---|---|---|
| Deployment to live networks, confirmations, source verification | It needs keys that are worth something, and those do not belong here | `forge script` |
| Keeping keys | The accounts here are public test accounts | `cast wallet` |
| Git: changes, diffs, commits | Other programs do it better | `git` |
| Installing dependencies | It downloads code that then runs on your machine | `forge install`, `forge soldeer` |

**Deploying to a live network.** Keep the key in an encrypted keystore, never in an argument, a file of the project or this app:

```sh
cast wallet import deployer --interactive            # once; asks for the key and a password
forge script script/Deploy.s.sol --rpc-url $RPC --account deployer --sender $ADDRESS             # only simulates
forge script script/Deploy.s.sol --rpc-url $RPC --account deployer --sender $ADDRESS --broadcast --verify
cast receipt $HASH --confirmations 5 --rpc-url $RPC
```

`--ledger` in place of `--account` signs with a hardware wallet. Read the simulation before you add `--broadcast`: it does not ask again.

**Version control.** Use `git` in the terminal or a program of your choice. The editor notices when an open file has changed on disk.

**Dependencies.** `forge install <owner>/<repository>` adds a Git submodule in `lib/`; `forge soldeer install <name>~<version>` takes a package from the Soldeer registry. Both download code that your tests then run, so look at what you install. Build afterwards.

## Develop

### Explorer

The project's files. Select one to open it in the editor. Build output (`out`, `cache`, `broadcast`), `node_modules` and `.git` are not listed. Other files whose names begin with a dot are shown in grey. A folder with such a name and more than 1,000 files in it, like `.venv`, says so instead of listing them, and `Ctrl+P` does not find them. Searching in files leaves them out, because they often hold keys, and `lib` as well.

A standard Foundry layout:

```
foundry.toml   configuration
src/           contracts
test/          *.t.sol tests
script/        *.s.sol deployment scripts
lib/           dependencies
```

### Editor

Edit project files and save with `Ctrl+S`; saving also builds. `Ctrl+B` builds at any time. Compiler errors appear at their line and in *Problems & output*.

Code intelligence comes from `forge lsp`, which reads unsaved text and never runs your project's compiler. Hovering shows signatures and documentation, and errors appear as you type.

| Key | Does |
|---|---|
| `F12`, `Ctrl`+click | Go to the definition, also into `lib/` |
| `Shift+F12` | List references |
| `F2` | Rename, after a preview of every changed line |
| `Ctrl+Shift+O` | Symbols of this file |
| `Ctrl+P` | Open a file by parts of its path, also from other panels |
| `Alt+←`, `Alt+→` | Back to where you were before a jump, and forward again |

**Tests from their line.** In a `.t.sol` file two marks stand beside each test: one runs it and then shows whether it passed, or passed without testing anything; the other debugs it. The mark beside the contract runs all of its tests. `Ctrl+Enter` and `Ctrl+Shift+Enter` do the same for the test the cursor is in. Tests that a contract only inherits, and `check_` functions, have no marks.

**While you audit.** Once the project has an [audit](#audit), `Alt+R` marks the function at the cursor as read, `Alt+N` writes a note at its line, and `Alt+Q` a question. A green bar stands beside what you have read, an orange one beside what has changed since. A mark at a line opens what is written there.

**Run tests**, in the toolbar of a `.t.sol` file, saves the file, runs its tests and shows them in [Tests](#tests). What you set under *Conditions* there applies, the filters do not. An error in another test file does not stop it. With *Build on save*, the build comes after the tests.

**Leaving the editor by keyboard.** `Tab` indents. Press `Escape` first, and it goes on to the next control. `Ctrl+M` switches it over until you press that again.

**Format** runs `forge fmt` on the open file. *Force rebuild*, in the command palette, first deletes the build output, the cache and saved counterexamples. It is refused if the project's settings would make Forge delete other folders.

### Problems & output

| Tab | Shows |
|---|---|
| **Problems** | How the last build of this session ended, with the compiler's errors and warnings. Select one to jump to its source |
| **Messages** | The last 50 messages of the app, with their time |
| **Output** | What Foundry commands printed. Of a very long output, the last lines are shown, with a note of how many were left out |
| **Node log** | What Anvil prints |

If Forge could not build at all, because it is missing or `foundry.toml` cannot be read, *Problems* gives the reason until the next build. The status bar and the dashboard say the same in a few words, such as *Built 12:03*, *2 errors* or *Not built yet*. A project you open again has not been built yet in this session, even if an earlier build left its files.

An error message stays in the corner of the window until you dismiss it. Other messages close by themselves, but not while you read them.

Running commands can be cancelled from the status bar. The app's own questions to Forge, such as `forge config`, are listed in *Output* only if they failed.

### Terminal

Real shells running your `$SHELL`, started in the project folder. `PATH` leads to the Foundry chosen in *Settings*, unless your shell's own start-up files put another one first, and `ETH_RPC_URL` is set if a node was running when the shell was opened, so `cast` talks to it without `--rpc-url`.

- In a project that is not trusted, a shell asks first. If you say no, **Open in home folder** starts one outside the project.
- Open several shells with **New shell**; closing a shell ends its process.
- Copy with `Ctrl+Shift+C`, paste with `Ctrl+Shift+V`.
- `Ctrl+K` and `Ctrl+B` go to the shell while a terminal has focus; use `Ctrl+Shift+P` for the command palette there. `Ctrl+1` to `Ctrl+6` always switch workspaces.

### Chisel REPL

Foundry's Solidity REPL. Enter one statement per line. Statements accumulate into one contract; an expression on its own line prints its value (on the same line as a statement, nothing is printed).

```
uint256 x = 41
x + 1
keccak256(abi.encode(x))
function double(uint256 a) pure returns (uint256) { return a * 2; }
double(x)
```

| Command | Effect |
|---|---|
| `!help` | List commands |
| `!source` | Show the generated contract |
| `!clear` | Start over |
| `!traces` | Toggle execution traces |
| `!memdump`, `!stackdump` | Raw memory and stack |
| `!rawstack x` | Raw stack value of a variable |
| `!fork <url>` | Fork an RPC for this session |
| `!calldata <data>` | Set `msg.data` |
| `!save`, `!load`, `!list` | Cached sessions |
| `!export` | Write the session as a script |
| `!quit` | Exit |

### Contracts

Deploy compiled contracts, or the built-in lab contracts, to the running node and call their functions from the unlocked Anvil accounts.

- `view` and `pure` functions are read with `eth_call`: no transaction, no gas spent.
- Other functions send a transaction that is mined into a block. One that would revert reports the decoded reason without mining; *Send anyway* mines it, so that you can inspect the failure.
- A revert is decoded against the contract's custom errors, `Error(string)` and `Panic(uint256)`.
- The *Calldata* tab explains encoded data word by word.

Numbers accept `1000`, `0xff`, `1e18`, `1.5 ether` and `20 gwei`. Arrays and tuples are written as JSON: `[1, 2]`.

Common panic codes: `0x01` assert, `0x11` arithmetic overflow, `0x12` division by zero, `0x32` array out of bounds.

Attaching a contract at an address names that address, also if it is a proxy. The name stays until you attach another contract there or connect to another node, whatever the code at that address is.

### Cast

Builds real `cast` commands from forms, for conversions, encoding and chain queries, and shows the exact command line. More of them are in [Cast commands](#cast-commands).

- A **function selector** is the first 4 bytes of `keccak256("name(type,...)")`.
- An **event topic 0** is the full 32-byte hash of the event signature.

### Architecture

Shows which of the project's contracts inherit from, create, use or reference others. Build first. The compiler reads the contracts when you look at this panel, which takes a moment in a large project, and longer with *Tests and scripts*. Select a contract for its members and source.

### Docs

This guide, offline. With **Follow panel** on, opening a panel through the app (command palette, buttons, links) turns to its page. Turn it off to keep your place.

### Settings

**Text size** goes from 90 to 175 %, also with `Ctrl+=`, `Ctrl+-` and `Ctrl+0`.

**Toolchain** shows which binaries are used. The first match wins:

1. the custom folder set in *Settings*
2. `$FOUNDRY_DIR/bin` or `~/.foundry/bin`
3. your `PATH`
4. the copy bundled with the app, if any

*Settings* warns when forge, cast, anvil and chisel are of different releases, or of one this app was not tested with. It also lists your [plugins](#plugin-views).

## Observe

### Blocks

Follows the chain live, including reorganisations. Search takes a block number, transaction hash or address. Select a transaction to inspect it.

- **Base fee** is burned and adjusts with how full recent blocks were (EIP-1559).
- **Gas used** is, since Glamsterdam, the larger of two counts, for what ran and for new state. The transactions pay for both, so together they can pay for more than the block shows.
- **State root** commits to every account and storage slot after the block.

### Transaction

One mined transaction from request to state change: sender, target, calldata, receipt, and its calls, events and storage differences, all decoded.

- The **intrinsic cost** of a transaction is what it pays before any code runs: 21,000 gas and its calldata. [Since Glamsterdam](#network-upgrades), a call without value pays 15,000, and ETH for an account that did not exist 183,600 more.
- `status 0` means it reverted: state changes are undone, but gas is still paid.
- **Logs** are emitted by events. Contracts cannot read them; off-chain code can.

*Replay with changes* tries the same transaction with different inputs. *Simulate* runs it in the original's place in its block; *Send* mines it on the current state.

**Names.** Deployments that share a name are shown with their short address. When only the function's selector matches, the heading shows the address, and the function's name is a guess; hover over it to see which ABI it comes from. Storage changes behind a proxy have the names of the code that made them, for any kind of proxy. *a or b* means that two contracts use one slot for different variables: a storage collision.

### EVM debugger

Steps through a mined transaction, a simulated call or a test, by source line or by opcode, with variables, stack, memory, storage, calldata and gas. *Edit and re-run* compares the new run with the previous one. *Playground* runs assembly you write, by opcode.

**Lines** goes from one line of Solidity to the next. The source has the most room there: 80 characters of a line beside the tests in a window of 1480 pixels, and 120 if the debugger [fills the workspace](#dashboard). Each button has a small one beside it that does the same backwards:

| Button | Keys | Backwards | Goes |
|---|---|---|---|
| *Next line* | `F10` or `→` | `Ctrl+F10` or `←` | to the next line, past the calls in this one |
| *Into* | `F11` | `Ctrl+F11` | to the next line, also in a function that is called |
| *Out* | `Shift+F11` | `Ctrl+Shift+F11` | to where the function was called |
| *Continue* | `F8` | `Ctrl+F8` | to the next breakpoint, or else to the failure or the end |

- **Breakpoints**: press a line number to set one, and again to remove it. On a line without code it goes to the next one that has some. A ring in place of a dot means that this run does not get there. Breakpoints stay until you close the app.
- **Run to a line**: hold `Ctrl` and press its number. If the run was there before, it goes back.
- **Libraries**: lines in `lib/`, `node_modules` and `dependencies` are passed over. *Libraries too* stops there as well, and a breakpoint does in any case.
- A modifier counts as part of its function. A loop stops at each line every time round, but one written on a single line only once.
- The optimizer moves and merges code. With `via_ir` and the optimizer on, some lines are missing for that reason, and now and then one comes too early.

**Opcodes** takes single steps, with `←` and `→`, and shows the instructions and the stack beside the source. In *Lines*, the stack is one of the tabs. *Jump to* finds the next storage write, call, log or jump. Instructions that the compiler adds belong to no line; the last one before stays on screen, in grey.

**Variables** shows local variables and state by name, with type and value, as they are before the current line runs. State that your contract or its bases in the project declare comes first, and what it has from libraries such as `forge-std` after it. What has changed since the last stop is marked. Entries of mappings appear once the run has gone to them; the field below looks up others, such as `balanceOf[0x…]`, `list[0]` or `p.x`.

- The values come from Foundry's own debugger, which runs the test, transaction or call a second time. The app compares both runs step by step. If they part, it shows nothing from there on, and says after which instruction.
- They can be read of tests, of mined transactions and of simulated calls, with source in the open project. The built-in labs have none. For transactions and calls, Foundry compiles the project once more, in a folder of the app's own.
- A transaction that you edit and run again keeps its place: the state before it, with the time, fees and random number of its block. Foundry sees two things otherwise: it takes the gas limit of the call for `block.gaslimit`, and it does not take the price of the gas from the sender beforehand. A contract that asks for these has variables up to there.
- **With the optimizer on, a value may be a little behind.** Compiled via IR, local variables are not known at all. For a test, *Run without it* compiles without both; gas and opcodes are then not those of your settings, and the app says so.
- State that the run has not touched so far has no value here. *Storage* reads it from the node.
- On a node the app did not start, reading the variables of a transaction, or of a call in its place, takes many requests. So it waits until you press *Read variables*.

- The **stack** holds up to 1024 words of 32 bytes; only the items near the top are reachable by `DUP` and `SWAP`, and by `DUPN` and `SWAPN` since Glamsterdam.
- **Gas** of a step is all that it cost, without what a call spent inside. The end of a call has costs as well: storing the code of a new contract, the gas that a failure burns, and since Glamsterdam the gas for new state that comes back. In a test, Forge runs each call as a transaction of its own, whose base cost stands beside the call.
- **Memory** is cleared after each call and costs more the further it grows.
- **Storage** persists between transactions and is the most expensive to write.

Memory is copied at every step, so long runs are shown without it, and very long ones only in part: the end if the run failed, otherwise the start. The end of a test keeps the calls that led to it. A dashed line marks where steps are left out, and *Storage* and *Call frames* then list only what the shown steps contain. For a successful transaction, **Show the end** switches. Outcome and gas always describe the whole run.

Constructors have source as well, with base constructors and the variables set where they are declared. Their frame reads *new Vault(…)*, with the arguments it was given, and a test that fails in one opens at the failing line. There is no source if the code matches no contract you have, or if the trace was too large to record memory; the reason is shown in its place.

### Compare

Two executions side by side: two transactions, a transaction and a replay with other inputs or other code, or a test before and after an edit. Press **Compare** on a transaction or in the debugger to make run A, then choose run B. You see where they part, gas per call, and differing storage writes and events.

Call frames are matched first, then instructions by program counter, or by opcode if the bytecode differs. The first row that differs is where the runs part.

A replay runs in the original's place: after the transactions before it in the block, with that block's time, and with its fees and access list. So an unchanged replay does the same as the original. The app checks this each time and says so if the node cannot do it.

### Storage

A contract's storage slots, each drawn with the variables packed into it, decoded with the compiler's layout. Mapping entries can be looked up by key, also by `string` and `bytes`, and earlier blocks can be read.

| Declaration | Where the value lives |
|---|---|
| Value types | Slots in declaration order, packed right to left when they fit |
| Mapping value | `keccak256(abi.encode(key, slot))` |
| Dynamic array | Length at `slot`, items from `keccak256(slot)` |
| Short string or bytes (under 32 bytes) | Data and length in `slot` |

**Proxies.** A proxy keeps the variables of another contract, whose code works on its storage. *Storage* lists a proxy that follows ERC-1967, directly or through a beacon, with the layout of the contract it points to, and follows upgrades when you go back to earlier blocks. In transactions and the debugger the names come from the code that ran, whatever the kind of proxy. *a or b* means that two contracts use one slot for different variables, which is a storage collision.

```
cast storage <address> <slot>
forge inspect <Contract> storageLayout
```

### Bytecode

Disassembles a contract or pasted hex. **Creation code** runs once and returns the **runtime code** that is stored on chain. Each instruction is explained in the [opcode reference](#opcode-reference). The size is compared with the limit on mainnet now and, where that is different, before or after the nearest [upgrade](#network-upgrades).

### Notebook

An experiment as one file: the chain state, node settings, address labels, the contracts and sources involved, and transactions in your order with notes.

- **Export** looks for private keys, your mnemonic, RPC URLs and paths of this machine, and refuses if it finds one. It cannot recognise everything. Whoever has the file can read the whole chain.
- **Import** shows a summary first. Loading replaces the running node and leaves your project alone.
- Listed transactions can always be debugged. Tick "Keep history for every block" to include the others.
- An experiment recorded on a fork replays its transactions offline. New calls to forked contracts need an RPC URL of that chain.

## Simulate

### Node

Starts and configures Anvil (fork URL, block time, hardfork, base fee) and controls it while it runs: mining, time travel, balances, impersonation, snapshots, reorganisations. *Scenarios* save the whole chain state to disk. Anvil ends with the app.

Forking copies state on demand from a remote RPC, so you can act on real contracts locally. It needs network access. A fixed block number makes runs repeatable, but public endpoints usually keep only recent state: leave the block empty there, or use an archive endpoint.

**Hardfork** sets the rules of the chain, for example those of [Glamsterdam](#network-upgrades) before it comes. A fork has the rules that its chain has at that block, unless you choose others.

After a change that mines no block, such as *Set balance*, open panels read again. A change made outside the app, such as in a terminal, shows when you come back to the window or show a panel again.

### A node the app did not start

*Node → Attach* connects to a node that is already running. It is shown as *Attached*, and is left running when the app ends. Unless it says that it is a test node (Anvil, Hardhat or Ganache), the header names its chain in a warning colour, and its accounts are called Account 0, Account 1 and so on.

Before anything is sent to such a node or signed by it, the app asks, and shows the chain, the host, sender, receiver, value and the largest fee. *Do not send* is preselected. On a test node you can choose not to be asked again until you detach, or until another node answers at its address; elsewhere every send is asked about. This holds for contracts, lessons, labs, plugins, and Cast and Forge commands run from the app's panels.

It does not hold for the terminal and Chisel, which are yours to use, nor for what the tests and scripts of a project you trust do themselves. The same is true of files: the app does not empty a folder that is not the project's own, but `forge clean` typed in the terminal does what the project's settings say. The app's own Anvil never asks, also when it forks a public chain: nothing you send there leaves your computer.

### Networks

More local chains beside the main node, and a bridge between two of them with real contracts: the *Bridge lab* sample, for teaching and not for real funds.

1. **Set up bridge**, then lock some COIN on chain A.
2. Mine until the validators' wait is met.
3. Press **Relayer step** twice: once to sign, once to deliver.

Then attack it: deliver again, alter the amount, invent a lock, or set the wait to 0 and reorganise chain A. Each refusal names the check that caused it, and you can switch checks off to see what they prevent. A reorganisation after a delivery is the one thing no contract can check. Only waiting for confirmations helps.

*Gossip model* is a **simulation** of how a transaction spreads between nodes, since Anvil has no peers.

### DeFi lab

Tokens, a constant-product pool, an oracle and a lending market on your local node. Trade against the curve, run a sandwich attack, or crash the price and watch liquidations. More tabs cover the rest: press *Deploy model* in each.

- **Constant product AMM:** reserves satisfy `x * y = k`; a larger trade moves the price more (price impact).
- **Impermanent loss:** what a liquidity provider gives up against simply holding, when the price ratio changes.
- **Liquidation:** a loan whose collateral value falls below the threshold can be repaid by someone else for a bonus.
- **Flash loan:** borrowed and repaid in one transaction, or the whole transaction is undone.
- **Vault inflation:** the first depositor of a naive share vault can round the next deposit down to nothing by donating to the vault.
- **Concentrated liquidity:** the same money in a narrower price range trades like a larger pool, until the price leaves it.
- **Stable swap:** a curve that stays near 1:1 while the pool is balanced, for assets that should be worth the same.

Every model is simplified, and says how. The contracts are in the *DeFi lab* sample if you want to change them.

## Test

### Tests

Runs `forge test` under conditions you choose: unit, fuzz, invariant and fork tests. A test is any `test*` function in a contract that inherits `Test`; `setUp()` runs before each one.

- A test with parameters is a **fuzz test**. *Seed sweep* repeats one over several seeds.
- An `invariant_*` function is an **invariant test**: it must hold after random sequences of calls.
- **Tested nothing** stands beside an invariant test that passed although no call succeeded. Forge passes it, as nothing ever changed, but it would pass whatever the contract does. Usually `setUp()` has to bring about a state first, or a [handler](#fuzz-and-invariant-testing) has to narrow the inputs. If only some functions never succeeded, the result names them.
- A failure comes with a counterexample that can be copied as a regression test.
- *History* compares two runs.

**Under other compiler settings** (*Optimizer runs*, *EVM version*, *Compile via IR*), here and in *Gas*, a run compiles in a folder of the app's own, and your build stays as it is. Only if a test could notice, because it reads from `out/` or the project allows `ffi`, the run uses the project's folder, and the next build compiles everything again.

**Under other rules.** `amsterdam` as *EVM version* runs your code as it is under the rules of [Glamsterdam](#network-upgrades), since compilers do not build for it yet. In the terminal this is `forge test --hardfork amsterdam`. Tests on a fork go by your project as well, and not by the chain: if that has newer rules, the results say so.

**Debug opcodes** runs one test again with every step recorded, and opens it at the last line of your own code before the failure. Of a failed test that is on screen this run is recorded beforehand, so that the debugger opens at once. It is recorded again if anything has changed since, and never beforehand for a test that starts programs, uses files or the environment, or reaches a node. From there you can go line by line, also backwards. It needs no node, and *Run again* compares the result after you change the code. The menu next to the test name switches between `setUp()`, the calls of an invariant sequence and the test itself.

See [Fuzz and invariant testing](#fuzz-and-invariant-testing) for configuration, and [Cheatcodes](#cheatcodes) for `vm`.

### Saved results

**Save…** in *Tests*, *Medusa and Echidna*, *Coverage* and *Mutation* writes a new file to `reports/` in the project, named by kind and time. Nothing is overwritten. Remote URLs, known keys and your home folder are taken out. Git does not ignore `reports/` unless you say so in `.gitignore`.

- *Tests* writes the last run as JSON: conditions, summary, and each test with its status, reason, figures and counterexample, and whether it tested nothing. Traces, logs and the fork's address are left out.
- *Coverage* writes forge's lcov.
- *Mutation* writes JSON with your marks. It quotes the code that was changed.

### Campaigns

One fuzz test, or the invariants of one contract, run against a time limit. Forge reports every five seconds, and the tab charts it: edges covered, corpus size, and calls for invariants.

With a **corpus**, inputs that reach new code are kept in `cache/studio-corpus` and reused by the next campaign. Entries can be replayed, minimised, debugged and copied as regression tests. `forge clean` leaves them alone, but it deletes a corpus whose folder `foundry.toml` names.

A campaign that passed although every call reverted says that it tested nothing, as in [Tests](#tests).

A failure that forge has **saved** is replayed before any new search, here and in ordinary test runs. Forget it to search again.

### Medusa and Echidna

Two fuzzers that are not part of Foundry. They deploy **one contract** and send it many sequences of calls, looking for one that breaks a rule. Forge's invariant tests do something similar; a second opinion from a tool that searches differently is worth having in an audit.

Install [Medusa](https://github.com/crytic/medusa/releases) or [Echidna](https://github.com/crytic/echidna/releases) and `crytic-compile`, which both need, then press *Look again* in the tab. The app installs nothing.

A rule is a function that takes nothing, returns a `bool`, and has a name beginning with `property_` or `echidna_`. Both prefixes work in both tools:

```solidity
contract TallyProperties {
    Tally tally = new Tally(); // there is no setUp: do it here or in the constructor

    function add(uint8 amount) public { tally.add(amount); }

    function property_total_stays_small() public view returns (bool) {
        return tally.total() < 1000;
    }
}
```

1. **Choose** the contract and the fuzzer. The list holds what has been built; if the last build failed, the tab says so. The contract has to deploy without arguments, and only its own functions are called: a contract like the one above passes calls on to yours. `setUp`, `targetContract` and handlers of Forge's tests do not apply.
2. **What counts as a failure**: a property that returns false, or a failing `assert` in any other function.
3. **Run.** You see calls, coverage and what is broken so far. *Stop* keeps what was found. A run can go on for some seconds after its limit, while a sequence is shortened: about 20 at most, or 50 with Echidna and both prefixes, since it takes one prefix at a time and shares the time between them.
4. **Read the result.** *Broken* comes with the shortest sequence found: calls, senders, values, and time passing. *Not broken in N calls* is no proof. *Not judged* says why the tool could not check it. *Tested nothing* means that every call reverted, so that the property held says nothing; with asserts it is *No call succeeded*, for each function. Medusa reports how calls ended, and the app lists the functions of which none succeeded, with the most frequent reason. Echidna does not. There the app looks at the lines that ran: if no call got to the last statement of a function, it says *probably*. It can miss some, such as functions written on one line or inherited from another file.
5. **Use it.** *Copy as Foundry test* gives a test that repeats the sequence and fails in the same place, so that it can stay in your test suite after the fix. *Debug opcodes* opens your contract at the call that broke the property, *Add to audit* makes it a finding, and *Save…* writes the results to `reports/`.

With *Keep the corpus*, inputs that reached new code stay in `cache/studio-fuzz/<tool>/<contract>` and are tried first next time. Failures from earlier runs are reported only if they still happen. Coverage points are counted differently by each tool, so compare only runs of the same one.

Forge builds the project into a folder of the app's own, and the fuzzers read that. They write nothing into your project apart from the corpus, may not start programs (`ffi` is off whatever your settings say), and reach no node.

### Symbolic testing

A fuzz test tries examples. A symbolic test follows every path through the code with unknown inputs and asks an SMT solver whether any input can break an assertion.

```solidity
function check_FeeIsNeverMore(uint128 amount) public view {
    assertLe(pool.fee(amount), amount);
}
```

- It needs an SMT solver such as Z3 (`sudo apt install z3`). The *Starter* sample has two properties to try.
- Names start with `check_`. A normal `forge test` skips them.
- **Holds** means no input breaks it within the limits shown: paths, steps, loop iterations, lengths of dynamic inputs.
- Only assertions count. An input that makes the property revert is passed over, so do not check with `require`.
- Narrow the inputs with `vm.assume`. Loops, and products of two unknowns, are what makes a property undecidable in practice.
- An `invariant_` function is checked over every sequence of calls up to a length you set. It needs `targetSender` in `setUp()`.
- A counterexample opens in the debugger or becomes a regression test.

### Mutation testing

Coverage tells you which lines ran; mutation testing tells you whether anything would notice if they were wrong. Forge changes an operator, a condition or a value, runs the tests, and repeats that for every place it can. It works on copies, so your files stay as they are.

A **missed** change is one that every test still passes with. It is shown at its line, with a hint at the missing test. Common causes: the boundary of a comparison is never tested, the result is never read, or only one call is made from a zero starting value. Some missed changes are harmless because the contract behaves the same.

**Compile with Solar** uses the compiler that comes with Foundry from version 1.10 on. It is experimental, and runs took a quarter to a third of the time in trials, with the same changes missed. Solidity's own compiler stays the usual choice; *Check with the project's compiler* repeats the run with it. Fuzz tests catch some changes only by chance, so two runs can differ by one or two with either.

**Only what has changed since…** appears if the [audit](#audit) keeps an earlier version of the code. Forge still changes the whole file, but only the functions that are new or different count and are shown.

**Mark as equivalent** says so for one change, and takes it out of the score. The mark is kept for this project, also when the function moves, and is dropped once anything in the function changes.

```sh
forge test --mutate src/Vault.sol
```

### Gas

Cost per function from `forge test --gas-report`. It compares contracts that share a function, and compares against a saved baseline, another optimizer setting, or the rules before and after a [network upgrade](#network-upgrades). A baseline measured by another release of Forge is marked, since releases count gas differently. Try the *EVM lab* sample.

Numbers depend on the inputs your tests use and on optimizer settings. In the terminal:

```
forge test --gas-report
forge snapshot
forge snapshot --diff
```

### Coverage

Which lines and functions the tests execute, from `forge coverage`. Coverage compiles without the optimizer; if that fails with "stack too deep", run `forge coverage --ir-minimum` in the terminal, which loses some hits.

A striped line marked ◐ ran, but not every way. Select or hover over it to see what never ran. *Next partly covered line* jumps between them. Forge reports no branches for loops, `switch`, `assert`, `&&` or `||`, and says nothing when an `if` without `else` was never false.

Covered code is not necessarily checked code: a line can run without any assertion about its effect.

### Security

**Findings** come from `forge lint`, with an explanation of each risk: why it matters, how it goes wrong and the usual fix. To silence one you have judged harmless, put this above the line:

```solidity
// forge-lint: disable-next-line(block-timestamp)
```

**What a project silences is shown apart.** Settings such as `exclude_lints` and comments like the one above keep a scanner quiet, and in a project of somebody else you would take that for good news. So the app asks both scanners for everything as well. *Silenced by the project* lists what only comes then, and you decide on it as on any other finding. The audit names it, too.

A linter knows patterns, so an empty list does not mean a contract is safe. Logic errors, economic attacks and missing access rules look like ordinary code to it.

**One list with the audit.** Each finding says what was decided about it, and *Audit → Findings* shows the same findings:

- *Add to audit* takes it up as a finding, with a number such as F-01.
- *Not a flaw* sets it aside. It moves to a tab of its own, no longer counts as a risk, and stays out of the report. *Add to audit* there takes that back.

Decisions are kept in the project's audit, so they are still there after the next scan. A decision belongs to the code it was made about. It goes along when that code moves up or down in the file, and does not pass to another finding of the same kind. When the function around it has changed, you are asked again: *Still not a flaw* confirms it for the code as it is now. A change elsewhere, such as in a modifier or in a function that it calls, is not noticed.

**Slither** joins in if you have installed it. What both tools report at one place is one entry that names both. Running it executes the project's build, so only do that with code you trust. Of a project's `slither.config.json`, only what limits the findings counts here. Its other settings could name programs to run and files to write.

**Exploit demonstrations** run reentrancy, `tx.origin` phishing and oracle manipulation against a flawed contract and its fix, with real transactions and only on a node this app started. Open the transactions to follow the calls. The contracts are in the *Security lab* sample.

### Audit

An audit of the open project, from scope to report. It is kept in `audit/audit.json`, as text. Whoever gets the project gets the audit, unless you leave that folder out. Version 0.1.0 of the app refuses a file with notes, marks or a commit in it, because it would lose them.

1. **Scope**: choose contracts, and see their size, coverage and how many functions are open to anyone. *Version under review* names the commit; the app reads it from Git's files and tells you when another one is checked out.
2. **Attack surface**: for every function that can be called, who may call it, what it writes, whom it calls, and on whose answers it relies, such as a price oracle's. It is read from the code, following modifiers, internal calls, overrides, libraries, and helpers that answer yes or no, such as `_isAuthorized(onBehalf)`. *Caller checked* means that a condition lets only certain callers in. Whether it is the right condition is for you to judge. Of assembly, only calls and storage writes are seen.
3. **Reading**: every function, modifier and declaration in scope, and whether you have read it, with your notes and questions. Mark and write in the [editor](#editor) or here. All of it goes along with the code when it moves. When a function changes, its mark no longer counts, and its notes ask whether they still hold. Comments do not count as a change. A note can become a finding.
4. **Checklist**: fourteen topics with questions, the findings of scanners and the functions worth reading for each. That nothing is listed does not mean that nothing is wrong.
5. **Findings**: severity from impact and likelihood, and a **proof**: a Forge test that shows the flaw. An exploit test *passes* while the flaw exists; a test of a rule *fails*. After a fix, run it again, and read why it changed: it should be because the attack is stopped. *Add to audit* in *Security* and *Tests* starts a finding. For a property that a fuzzer broke, and for a failing fuzz or invariant test, it also writes the proof to `test/audit/`: a test that repeats the calls that failed. A file that is there already is never overwritten. *Write a new test* can start from the set-up of one of your test contracts. Below yours stands what scanners report about the scope and nobody has decided on; take each up, or say that it is not a flaw. A scan in *Security* counts here, too, Slither's included. What you have set aside or accepted comes up again when its function has changed, also if you noted it by hand.
6. **Changes**: what is different from an earlier version, see below.
7. **Report**: Markdown or a single HTML page, with the SHA-256 hash of every file, so that it is clear which version was reviewed, with the code of each proof, the versions of the tools and the compiler's settings, and with what is still missing, such as findings of scanners that nobody has decided on. Remote URLs, known keys and your home folder are left out of the saved files.

A finding marked as fixed is not taken at its word. If its proof still works, or the code has changed since, it says so here and in the report.

**After a change.** Under *Changes*, keep the code as it is, for example when you hand over your findings. Or take an earlier version from a folder. The app keeps that copy in `audit/baseline.json` and compares with it, so no Git is needed.

- *Code* lists each function, modifier and declaration that is changed, new, gone or moved, with the lines that differ, the functions from outside that run it, and the findings about it. Code is known again under another name or in another file. *No finding is about it* is worth a look: a fix should not change more than it says.
- *Storage and interface* shows which variables have another place or type, which breaks the upgrade of a proxy, and which functions, events and errors came or went. This comes from the compiler, so it is missing for a version from a folder.
- *Proofs* runs the tests of all findings at once against the code as it is now, and shows what each said before and says now.

All of this goes into the report. It also names what is left: questions without an answer, functions that you have not read in this version, and changes that no finding is about.

## Bitcoin

### Bitcoin chain

A private chain, run by your own copy of **Bitcoin Core** in its *regtest* mode. It is not included: install it, or unpack a release from bitcoincore.org and choose its folder in the panel. The app connects it to nobody and keeps its data in the app's own folder, apart from any wallet you have. Its coins are worth nothing.

You see three people with a wallet each, their coins as a graph, the waiting transactions, and the blocks. A chain starts with 105 blocks, because the reward of a block can only be spent after 100 more. Blocks are found when you say so.

- **Coins** are what exists on the chain; a balance is only their sum. A payment uses up whole coins, so it usually has two outputs: the payment, and the change.
- **Waiting transactions** are in the node's memory pool. *Pay more* starts a replacement for one: the same coins, a higher fee.
- **Take back the last block** shows what a reorganisation does: its transactions wait again, and a conflicting one could take their place.

If the app was killed, *Start* ends the node it left behind. Only one window of the app can run the chain at a time.

### Build a transaction

The steps a wallet hides: choose the coins to spend and what to make of them, see the fee, sign, ask the node what it thinks, send. What goes in and does not come out is the **fee**, so forgetting the change gives it all to the miner.

Try to spend a coin twice, replace a payment with a better paying one, or lock it until a later block, and read why the node agrees or refuses.

*Ask the node* checks a signed transaction without sending it. If it refuses, the reason is given in words, with Bitcoin Core's own next to it. Coins that a waiting transaction spends can be chosen as well: that is an attempt to spend twice.

A name as the receiver stands for a new address of that person.

### Script

A coin is locked by a small program. To spend it, an input brings data, and the two are run together: if a true value is left, the coin is unlocked. There are no loops and no storage, only a **stack**.

- *Step through its script*, at a transaction on the chain, runs the real input with its signature.
- Write numbers, `'text'`, `<hexadecimal data>` and operations. Signatures belong to one transaction, so they only fit scripts taken from the chain.
- *Stays locked* comes with Bitcoin Core's name for the reason. The interpreter gives the same answers as Bitcoin Core on its own test cases.
- Scripts of your own need no Bitcoin Core.

### Locks

Create a coin with a condition, then try the ways to spend it: two signatures of three, not before a block, not until the coin has an age, a secret or a timeout, and Taproot with a key or one of two scripts. Each try is a real signed transaction. The node says which it accepts and why it refuses the others.

- *Try* spends nothing; *Send* uses up the coin. Where a condition needs time, mine blocks.
- A script cannot see the chain. It checks what the transaction claims, and the node holds the transaction to that.
- For Taproot, a table shows what each way makes public and how large it is.
- The keys are made for your private chain only.

## Learn

### Experiments

Steps to try and change, in any order. The transactions they send can be inspected in the *Observe* workspace. Keys and seed phrases there are for learning: never enter one that holds money.

- **Foundations** covers what Bitcoin and Ethereum share: hashes, keys and signatures, seed phrases, Merkle trees, chained blocks. All of it is calculated for real on your computer, without a node.
- **The EVM and Solidity**: opcodes, storage, ABI encoding, gas, delegatecall, vulnerabilities, testing, transactions, consensus and DeFi, on your local node.
- **Bitcoin**: coins and change, fees and replacement, double spends and confirmations, difficulty, and a payment channel. Most steps run on your private Bitcoin chain and offer to start it. They use coins of their own, and blocks that hold only their own transactions, so what you have waiting stays waiting.
- **Ethereum in depth**: encode a transaction byte by byte, check `eth_getProof` against a block header yourself, fill blocks and follow the fee, send blobs, and search the log filter of a header. Proofs are checked against a block that was just mined, because Anvil's headers leave out balances set by hand, and not on a forked node.
- **Accounts and rollups**: an account made of code, operations that somebody else sends and pays for in the manner of ERC-4337, EIP-7702 and two ways it loses money, and a small optimistic rollup with a fraud proof. The contracts, in the *Accounts and rollups lab* sample, are reduced for learning. Some steps move the node's clock, which stays ahead until Anvil is restarted.

The small chain in *Blocks and chains*, and the miners who join and leave in *Difficulty*, are simplified models, and say so.

### Challenges

Flawed contracts to exploit and then to fix, in any order. Each is a project of its own, so every tool of the app works on it, and what you write is kept.

1. **Exploit it**: write `exploit()` and check it. It runs against the original contract. It has what an attacker has: contracts of its own, and time where the scenario allows it. Cheatcodes that act as somebody else, make ether or write storage are refused.
2. **Fix it**: change the contract and check it. It has to stop your exploit and others that use the same flaw, and to keep doing its job. Keep its names, its constructor and its functions: the checks call them.

- **Hints** come one at a time. The kind of flaw is named once you have exploited it, and the solution explains what would not have been enough.
- *Audit it* and *Record it as a finding* use the [Audit](#audit) panel as for any project, with your exploit as the proof. After your fix, run the proof again.
- Challenges marked *Bitcoin* are about a locking script. You write unlocking data and a better script right there; names such as `<sig:you>` stand for signatures and keys. The app's own interpreter judges them by the rules of a block, so they need neither Foundry nor Bitcoin Core, and they can be stepped through in *Script*.

[Writing your own](challenges.md) needs no code outside Solidity.

### Consensus model

An illustrative **model** of how validators agree on a chain. Unlike the rest of the app it does not run Foundry or a real network: Anvil has a single block producer and no consensus. Its *Real reorg* section uses Anvil.

## Plugins

### Plugin views

A plugin adds commands, lessons and names for trace data with a JSON file, and panels with HTML. It is a folder in the app's plugins directory; press *Reload* in *Settings* after you put it there. [Writing plugins](plugins.md) says how to make one; `examples/plugins/hello-studio` is a working example.

Nothing of a plugin is used until you press **Enable…** and have read what it adds. Changing its files turns it off again. A plugin with invisible or direction-changing characters in its name or commands does not load.

**Commands** run one of the four Foundry tools with your rights, like those you type. Each argument is passed as it is, with no shell in between.

**Names** that come from a plugin are its claims. They are marked *plugin* and have the address beside them; hover over one to see which plugin. Your own labels, deployments, test accounts and project come first.

**Panels** are experimental. They run in a sandboxed frame without files, programs or network. They can read the chain, and ask to send a transaction, which you confirm each time.

## Cheat sheets

### Forge commands

```sh
forge init my-project
forge install OpenZeppelin/openzeppelin-contracts
forge build --sizes
forge fmt
forge lint

forge test -vvv                      # traces for failing tests
forge test --match-contract Vault --match-test testWithdraw
forge test --match-path test/Vault.t.sol
forge test --watch
forge test --fork-url $RPC --fork-block-number 20000000
forge test --debug --match-test testWithdraw

forge coverage --report summary
forge snapshot
forge inspect Vault abi
forge inspect Vault storageLayout

# simulate a script, then send it
forge script script/Deploy.s.sol --rpc-url $ETH_RPC_URL
forge script script/Deploy.s.sol --rpc-url $ETH_RPC_URL --broadcast --account deployer --sender $ADDR

forge create src/Vault.sol:Vault --rpc-url $ETH_RPC_URL --account deployer --broadcast
```

`deployer` is a keystore made with `cast wallet import deployer --interactive`. A key given as an argument can be read by every program on the computer.

`forge create` only simulates unless `--broadcast` is given. Put `--constructor-args` last.

### Cast commands

```sh
# encoding and hashing
cast keccak "hello"
cast sig "transfer(address,uint256)"
cast calldata "transfer(address,uint256)" $TO 100
cast decode-calldata "transfer(address,uint256)" $DATA
cast abi-encode "f(uint256,address)" 1 $TO
cast 4byte 0xa9059cbb                  # looks the selector up online

# units and bases
cast to-wei 1.5 ether
cast from-wei 1500000000000000000
cast to-hex 255
cast to-dec 0xff

# chain
cast block latest
cast balance $ADDR --ether
cast tx $HASH
cast receipt $HASH
cast run $HASH                         # replay with a trace
cast call $TOKEN "balanceOf(address)(uint256)" $ADDR
cast send $VAULT "deposit()" --value 1ether --account deployer
cast storage $ADDR 0
cast index address $HOLDER 0           # slot of mapping[HOLDER] declared at slot 0
cast compute-address $DEPLOYER --nonce 0

cast wallet new
```

Chain commands use `--rpc-url` or `ETH_RPC_URL`.

### Anvil commands

```sh
anvil                                  # port 8545, chain id 31337, 10 funded accounts
anvil --port 8546 --accounts 20 --balance 100
anvil --block-time 12                  # mine on a timer instead of per transaction
anvil --fork-url $RPC --fork-block-number 20000000
anvil --dump-state state.json          # write state on exit
anvil --load-state state.json
```

Control it with RPC methods:

```sh
cast rpc anvil_mine 5
cast rpc evm_increaseTime 3600 && cast rpc evm_mine
cast rpc anvil_setBalance $ADDR 0xde0b6b3a7640000
cast rpc anvil_impersonateAccount $ADDR
cast send $TOKEN "transfer(address,uint256)" $TO 1 --from $ADDR --unlocked
cast rpc evm_snapshot
cast rpc evm_revert 0x0
```

The default accounts and keys are public. Never send real funds to them.

## Reference

### Cheatcodes

Available as `vm` in tests that inherit `forge-std/Test.sol`.

| Cheatcode | Effect |
|---|---|
| `vm.prank(a)` | Next call has `msg.sender = a` |
| `vm.startPrank(a)`, `vm.stopPrank()` | Same, for many calls |
| `vm.deal(a, amount)` | Set ETH balance |
| `hoax(a, amount)` | `deal` then `prank` (forge-std) |
| `vm.warp(ts)`, `vm.roll(n)` | Set timestamp, block number |
| `vm.expectRevert(E.selector)` | Next call must revert with it |
| `vm.expectEmit()` | Then emit the expected event, then make the call |
| `vm.expectCall(to, data)` | That call must happen |
| `vm.mockCall(to, data, ret)` | Fake a return value |
| `vm.assume(cond)` | Discard this fuzz input if false |
| `bound(x, min, max)` | Map a fuzz input into a range (forge-std) |
| `makeAddr("alice")` | Labelled address (forge-std) |
| `vm.label(a, "name")` | Name an address in traces |
| `vm.sign(key, digest)` | ECDSA signature |
| `vm.load`, `vm.store` | Read, write any storage slot |
| `vm.etch(a, code)` | Set code at an address |
| `vm.snapshotState()`, `vm.revertToState(id)` | Save and restore state |
| `vm.createSelectFork(url, block)` | Fork inside a test |
| `vm.recordLogs()`, `vm.getRecordedLogs()` | Capture events |
| `vm.envUint("KEY")` | Read an environment variable |
| `vm.startBroadcast()` | In scripts: send the following calls |

### Fuzz and invariant testing

Set in `foundry.toml`:

```toml
[fuzz]
runs = 256                 # inputs per fuzz test
max_test_rejects = 65536   # limit on vm.assume discards
# seed = "0x1234"          # fixed seed for repeatable runs

[invariant]
runs = 256                 # call sequences
depth = 500                # calls per sequence
fail_on_revert = false     # true: any reverting call fails the test
```

`forge config` prints the effective values. Override once with `--fuzz-runs`, `--fuzz-seed` or `--invariant-depth`.

```solidity
function testFuzz_Deposit(uint96 amount) public {
    amount = uint96(bound(amount, 1, 100 ether));
    // ...
}

function setUp() public {
    handler = new Handler(vault);
    targetContract(address(handler));   // fuzz only the handler
}

function invariant_Solvent() public view {
    assertGe(address(vault).balance, vault.totalDeposits());
}
```

A **handler** wraps the contract and bounds inputs, so random sequences spend their calls on meaningful actions. When an invariant breaks, Forge shrinks the sequence to a shorter counterexample.

### Network upgrades

An upgrade (or hardfork) changes what code may do and what it costs. **Glamsterdam** begins on mainnet on 26 January 2027 and has begun on the test networks Sepolia and Hoodi. The tools call it `amsterdam`. Rollups follow when they decide to.

| | Before | Since Glamsterdam |
|---|---|---|
| Payment to an account that exists | 21,000 gas | 21,000 gas |
| Payment to a new account | 21,000 | 204,600 |
| Base cost of a call without value | 21,000 | 15,000 |
| First write to a new storage slot | 22,100 | 110,020 |
| First change of a slot that was in use | 5,000 | 12,100 |
| `CREATE`, without the code | 32,000 | 195,600 |
| Each byte of a contract's code | 200 | 1,530 |
| First access to another account | 2,600 | 3,000 |
| Each byte of calldata, at least | 10 or 40 | 64 |
| Largest contract, largest init code | 24,576 and 49,152 bytes | 65,536 and 131,072 bytes |

- **Gas for new state** counts apart from gas for what runs: 1,530 for each byte that every node has to keep from then on. It comes back at once if the new slot is emptied in the same transaction, or if the call that made it fails.
- **Large contracts need large blocks.** The code of the largest one takes 100 million gas. Anvil's blocks hold 30 million unless you choose more in *Node*.
- **Every transfer of ETH to another account is an event**, `Transfer`, of the address `0xffff…fffe`. Code that counts the events of a transaction sees more of them.
- **New instructions**: `SLOTNUM` gives the number of the slot, `DUPN`, `SWAPN` and `EXCHANGE` reach deeper into the stack.
- `SELFDESTRUCT` in the transaction that created the contract no longer burns ETH that is left to the contract itself.

To see what it means for your contracts: *Gas → Compare → Before and after an upgrade* runs the same code under both rules. *Node* and *Tests* let you choose the rules. Forge 1.10 and 1.11 are not exact for deployments under the new ones; the receipt on a local node is.

### Opcode reference

In the app, this page has a table of every instruction with its stack items and gas, under the rules you choose. Stack items are listed top first. Gas is the base cost; what can add to it stands below the effect, but for memory expansion and data size.

### Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl+K` or `Ctrl+Shift+P` | Command palette |
| `Ctrl+P` | Go to a file |
| `F6`, `Shift+F6` | To the next panel on screen, or back |
| `Ctrl+Shift+M` | Let the panel fill the workspace, or bring the others back |
| `Ctrl+=`, `Ctrl+-`, `Ctrl+0` | Larger text, smaller text, usual size |
| `Ctrl+B` | Build the project |
| `Ctrl+1` to `Ctrl+6` | Develop, Observe, Simulate, Test, Bitcoin, Learn |
| `Ctrl+S` | Save the file in the editor |
| `Alt+←`, `Alt+→` | Editor: back and forward through the places you were at |
| `Ctrl+Enter`, `Ctrl+Shift+Enter` | Editor: run or debug the test at the cursor |
| `Alt+R`, `Alt+N`, `Alt+Q` | Editor, with an audit: mark the function as read, write a note, write a question |
| `Ctrl+M` | Editor: `Tab` leaves it, or indents again |
| `Ctrl+Shift+C`, `Ctrl+Shift+V` | Copy, paste in terminals |
| `F10`, `F11`, `Shift+F11` | Debugger: next line, into, out. With `Ctrl`, backwards |
| `F8`, `Ctrl+F8` | Debugger: on to the next breakpoint, or back to the one before |
