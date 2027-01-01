# Writing panels

Every panel is one default-exported React component in `ui/src/panels/<Name>.tsx`, registered in `PANELS` in `ui/src/docks.tsx` and lazily loaded. It can be in any workspace, at any size, and move while it runs: `openPanel(id)` opens it where the user is. Panels talk to each other only through the store.

## Read these first

| File | What it gives you |
|---|---|
| `ui/src/store.ts` | Global state (`useStore`, `get`, `set`), navigation (`openPanel`, `openTx`, `debug`, `openFile`), `build`, `useBuild` (how the last build ended), `toast`, `guard`, `LAB`, `labContract`, `shared.known/find` |
| `ui/src/lib/chain.ts` | `rpc`, `ensureNode`, `deploy`, `write`, `read`, `send`, `sandbox`, `snapshot`, `traceTx`, `traceCall`, `placeOf`, `callTree`, `stateDiff`, `identify`, `behind` (what a proxy points to), `runTool` (Cast and Forge) |
| `ui/src/lib/{names,proxy,unmined}.ts` | Names that two addresses share, whose layout names a slot, and which RPC methods change the chain without a block |
| `ui/src/lib/built.ts` | `have` and `completed`: what the page has of a build, and how the rest is asked for |
| `ui/src/lib/solidity.ts` | `outline`: the contracts and functions of a file, also of one that does not compile. `declared`: what each contract inherits from and which state it declares. `places`: finds code again after an edit |
| `ui/src/plugins/registry.ts` | `candidates` and `decodeCallAt`: which ABI decodes, in which order, and whether the contract is known or guessed |
| `ui/src/panels/report.ts` | `saveReport`: results as a new file in `reports/` |
| `ui/src/lib/{evm,abi,storage,format,opcodes}.ts` | Assembler, disassembler, source maps, trace analysis, ABI parsing and decoding, slot maths, formatting |
| `ui/src/lib/upgrades.ts` | What a network upgrade changes: limits, prices, dates, what Forge is told. `today()` has the rules of mainnet now, `holds(key, rules)` what is true under them. Never write a price or a limit into a panel |
| `ui/src/lib/format.ts` | Numbers, amounts and times. Dates and times only through `clock`, `dateTime` or `wall`: the packaged browser engine has old time zone rules |
| `ui/src/components/ui.tsx` | `useDialog` for anything that is a dialog without `Modal`, Button, Field, Input, Select, Tabs, Toolbar, Section, Empty, Stat, Badge, ErrorBox, KV, Hash, AddressName, CalledName, PluginMark, AccountSelect, Modal, Split, NeedsNode |
| `ui/src/components/{charts,Graph,CallTree,Code,Markdown}.tsx` | LineChart, BarChart, Meter; auto-laid-out clickable graphs; call traces; read-only Solidity |
| `ui/src/styles.css` | Theme tokens and layout classes (`fill`, `grow`, `pad`, `row`, `stack`, `cols`, `table`, `list`, `output`) |
| `crates/core/src/*.rs` | Backend methods: the list is `Studio::call` in `lib.rs` |

## Rules

- **Real execution only.** Results come from Forge, Cast, Anvil or Chisel. A purely conceptual model (consensus) must be labelled as a model in the UI.
- **Every state is designed**: no project, no node, running, empty, failed, success. Use `Empty`/`NeedsNode`, with the button that fixes the situation.
- **Errors say what to do next.** Throw from async `Button` handlers (they toast), or render `ErrorBox` when the failure belongs to a form. An error toast stays until it is dismissed, so it is only for what went wrong: `info` is for what was done, `note` for what was not done and is no fault, such as after the user's own no.
- **An empty list is not good news by itself.** If it comes from the build, ask `useBuild` whether there was one.
- **Work only for what is seen.** A panel goes on while it is hidden. If what it shows takes long to get, wait until the panel is in `shown`.
- **Guard against stale async results**: an effect that awaits must ignore its result after cleanup. Refresh what shows the chain as it is now when `useChainState()` changes; recorded things, such as a trace, do not reload. Select narrow slices of the store; never return a new object or array from a selector.
- **Money is `bigint`.** Convert to `number` only for drawing.
- Panels are docked at widths from about 300 px up. No horizontal page scroll; use `minmax(0, 1fr)`, wrapping rows and `Split`. If a panel is of no use below a greater width, say so as `needs` in `PANELS`: where it would get less, it opens as a tab.
- Panel-specific CSS goes in `ui/src/panels/<Name>.css`, imported by the panel, with every class prefixed (`.dbg-…`). Use theme tokens, never raw hex.
- Look: dense, calm, IDE-like. Flat surfaces with hairline dividers; no nested cards, gradients, glows, emoji or decorative icons. Sentence case. Monospace only for code, hashes and hex. The orange `primary` button is for the one main action in a view.
- Charts: series colours come from `SERIES` slots in fixed order and follow the entity; one y axis; a legend for two or more series; text uses text tokens, never the series colour. Status is an icon plus a word (`Badge`), never colour alone.
- A new panel needs a `###` page in `docs/guide.md` under the panel's title. The *Docs* panel shows it, and a test fails without it.
- Labels on every input, `aria-label` on icon-only buttons, keyboard reachable.
- Addresses that are not on the connected chain (test traces) are named through `LabelScope`, never `labelAddress`.
- Never print a label by itself: use `Hash`, `AddressName` or `nameOf`, which add the address where a name is shared or comes from a plugin.
- Send only through `send` or `rpc`. The core asks before anything goes to a node the app did not start; a way around that would be a hole.
- `ensureNode` belongs in click handlers, never in effects.
- Comment only what the code cannot say. No dead code or placeholders. TypeScript strict must pass.

## Trying a panel for real

`ui/e2e/harness.mjs` runs the UI in Chromium against real Foundry on random ports:

```js
import { withStudio } from '<repo>/ui/e2e/harness.mjs'
await withStudio(async ({ page, rpc, open, project, node, app, shot }) => {
  await project('starter')            // starter | defi-lab | security-lab | evm-lab
  await node()                        // Anvil, with its accounts known to the page
  const hash = await app(async (c, s) => (await c.deploy(s.labContract('Layout'))).receipt.transactionHash)
  const panel = await open('tests')   // focuses the panel, returns its locator
  await panel.getByRole('button', { name: 'Run tests' }).click()
  await shot('tests')                 // $SHOTS/tests.png
}, { width: 1480, height: 920 })
```

It fails on any browser console error. `window.studio` is the store module. The bridge binary must exist: `cargo build` in the repository root.

With `HARDFORK=amsterdam`, every Anvil that the app starts has the rules of that upgrade. `node e2e/run.mjs observe@amsterdam` does the same for one suite, and the full run has some of both. `sinceGlamsterdam(rpc)` tells a test which figures to expect.

The suites in `ui/e2e` work this way; add the new behaviour to the one that covers the panel, with expected values you worked out yourself rather than copied from the screen.
