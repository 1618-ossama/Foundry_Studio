# Foundry Studio

A desktop laboratory for the EVM. Write, test, debug, simulate and inspect smart contracts in one window, with [Foundry](https://getfoundry.sh) (Forge, Cast, Anvil, Chisel) as the execution engine underneath.

Ships as a Linux AppImage. No account, no cloud service, no telemetry.

![A transaction in the debugger: its block, the Solidity line that runs, and the variables by name](docs/images/debugger.png)

| Workspace | What it is for |
|---|---|
| **Develop** | Solidity editor with go to definition, hover, rename and live errors, project explorer, architecture graph, contract console, Cast builder, terminal, Chisel REPL |
| **Observe** | Block explorer, transaction inspector, debugger by source line and by opcode with stack/memory/storage, also for constructors and behind proxies, bytecode and storage viewers, two executions side by side, a notebook that shares an experiment as one file |
| **Simulate** | Anvil control (forks, time travel, snapshots, reorgs, saved scenarios, the rules before and after a network upgrade), several chains at once with a bridge you can attack, and a DeFi lab: AMM, lending, liquidations, sandwich attacks, flash loans, vaults, concentrated liquidity, stable swap |
| **Test** | Unit, fuzz, invariant, fork, symbolic and mutation tests, campaigns with live coverage and a corpus, Medusa and Echidna if installed, counterexamples, traces, failing tests in the opcode debugger, gas comparison, coverage down to the branch, results saved as files, explained findings of `forge lint` and, if installed, Slither, exploit demonstrations, and a whole audit from scope to report, with a test that proves each finding, which goes on after the code has changed |
| **Bitcoin** | A private chain run by your own Bitcoin Core: coins as a graph, transactions built by hand, fees, replacement, double spends, blocks taken back |
| **Learn** | Guided experiments on a live EVM and on what Bitcoin and Ethereum share, flawed contracts to exploit and then fix, and a proof-of-stake consensus model |

Plugins can add commands, lessons, names for traces and sandboxed panels. Each is off until you enable it.

A project from somebody else runs nothing until you trust it, and nothing is sent to a node the app did not start without your confirmation.

It is a laboratory, not a deployment tool: it does not send to live networks, manage keys, show Git or install dependencies. [Left out on purpose](docs/roadmap.md#left-out-on-purpose) says why, and the guide how to do these things in the terminal.

Everything except a few teaching models, which say so, is real: the numbers come from Forge, from transactions on an Anvil node, or from the calculation itself, never from mocks.

## Get it

Download it from the [latest release](https://github.com/1618-ossama/Foundry_Studio/releases/latest), for x86-64 Linux with glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 36 or later):

| File | For whom |
|---|---|
| `Foundry_Studio-…-x86_64.AppImage` | You have [Foundry](https://getfoundry.sh) installed |
| `Foundry_Studio-…-full-x86_64.AppImage` | You do not: it carries its own copy |

The `aarch64` files are for ARM computers and experimental: nobody has tried them on a real one yet. If you do, please say how it went.

```sh
chmod +x Foundry_Studio-*.AppImage
./Foundry_Studio-*.AppImage
```

If it does not start, [docs/install.md](docs/install.md#troubleshooting) knows the usual reasons.

New here? Open **Learn**, or create a project from a sample in **Develop** and press <kbd>Ctrl</kbd>+<kbd>B</kbd>. The [user guide](docs/guide.md) covers the rest; *Develop → Docs* shows it in the app.

## Build it

```sh
git clone https://github.com/1618-ossama/Foundry_Studio.git && cd Foundry_Studio
scripts/build-appimage.sh                  # needs only Podman or Docker; writes dist/
scripts/build-appimage.sh --with-foundry   # also bundles a pinned Foundry release
```

## Develop it

Needs Rust 1.85+, Node 22.12+ and Foundry. No WebKit headers are needed for this loop, because the UI runs in your browser against the real backend:

```sh
npm --prefix ui ci
cargo run -p studio-devserver     # terminal 1: backend on 127.0.0.1:4517
npm --prefix ui run dev           # terminal 2: open http://127.0.0.1:5173
scripts/check.sh                  # all tests, lint and types
```

The browser suites need Chromium once: `cd ui && npx playwright install chromium-headless-shell`. Run some of them with `node ui/e2e/run.mjs observe learn`.

After building an AppImage, `scripts/test-appimage.sh dist/<file>.AppImage` drives the real window in a container. `scripts/verify-reproducible.sh` checks that two builds are identical.

## Documentation

- [Install, configure, troubleshoot](docs/install.md)
- [User guide](docs/guide.md)
- [Security](SECURITY.md) and [contributing](CONTRIBUTING.md)
- [Architecture and decisions](docs/architecture.md)
- [Writing panels](docs/panels.md), [plugins](docs/plugins.md) and [audit challenges](docs/challenges.md)
- [Dependencies and licences](docs/dependencies.md), [releasing](docs/releasing.md)
- [Changelog](CHANGELOG.md) and [roadmap](docs/roadmap.md)

## Licence

[MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. Foundry Studio is an independent project and is not affiliated with the Foundry maintainers.
