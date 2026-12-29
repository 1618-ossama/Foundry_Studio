# Writing plugins

A plugin is a folder containing `plugin.json`, placed in the `plugins` directory of the Studio data directory (`data_dir` in the `toolchain.status` backend method). The folder name is the plugin's id.

**Nothing of a plugin is used until the user enables it**, in *Settings* or *Plugin views*, after a dialog that lists what it adds. The approval covers the exact bytes of `plugin.json` and of the view files (SHA-256): after any change the whole plugin is off until it is enabled again. While writing one, that means enabling it after each edit.

Commands, lessons and decoders are data, but a command, and a lesson step that uses `cast` or `forge`, starts that program when the user presses its button. `forge` runs the open project's code, so it asks for trust in the project like any build. [Views](#views) are code: they run in a closed frame. See [`examples/plugins/hello-studio`](../examples/plugins/hello-studio/plugin.json).

```sh
cp -r examples/plugins/hello-studio <data dir>/plugins/
```

## plugin.json

| Field | Type | Meaning |
| --- | --- | --- |
| `name`, `version`, `description` | string | Shown to the user |
| `commands` | array | Foundry invocations, see below |
| `lessons` | array | Experiments shown in the Experiments panel |
| `decoders` | array | Names for addresses, functions, events and errors, see [Trace decoders](#trace-decoders) |
| `views` | array | Panels written in HTML and JavaScript, see [Views](#views) |

All fields are optional. A file that is not valid JSON, a command using another tool, or a bad decoder name or address disables the whole plugin and reports why. So does an invisible or direction-changing character (such as U+202E) in the folder name, in `name`, `version` or `description`, or in a command's title, arguments or inputs. A lesson with such a character is skipped like any malformed lesson.

### Commands

| Field | Meaning |
| --- | --- |
| `title` | Label |
| `tool` | `forge`, `cast`, `anvil` or `chisel` |
| `args` | Argument list. No shell is involved; a `${name}` placeholder is filled from the input of that name |
| `inputs` | `{ "name", "label"?, "default"? }` for each placeholder |

A command runs Foundry with your permissions, and `forge` can execute code from the open project. Read a plugin before installing it.

## Lessons

```json
{ "id": "hello", "topic": "Plugins", "title": "Hello, EVM", "summary": "One sentence.",
  "steps": [{ "title": "…", "text": "Markdown", "widget": { "kind": "program", "asm": "…" },
              "check": { "question": "…", "key": "return", "hint": "optional" } }] }
```

`id`, `topic`, `title`, `summary` and at least one step are required; each step needs `title` and `text`. `widget` and `check` are optional. HTML in `text` is shown as text. A malformed lesson is skipped and reported in the panel with the field at fault. The types are in [`learn-types.ts`](../ui/src/panels/learn-types.ts), and the built-in lessons in [`learn-lessons.ts`](../ui/src/panels/learn-lessons.ts) are complete examples.

### Widgets

| `kind` | Fields | What runs | Check keys |
| --- | --- | --- | --- |
| `program` | `asm`, `calldata`?, `value`? | Assembles and traces the bytecode without mining | `return`, `gas`, `status`, `slot:<n>` |
| `contract` | `setup`, `calls`, `watch`? | Deploys contracts and sends transactions | each watch `label`, `gas`, `status`, `return`, and `k change` when `reserve0` and `reserve1` are watched |
| `compare` | `contracts` (two or more), `length` | Calls `add(uint256[])` on fresh deployments and compares gas | `cheapest`, each contract name (gas) |
| `abi` | `signature`, `args` | Encodes and decodes calldata, verified with `cast` | `selector`, `words`, `offset:<argument>` |
| `cast` | `commands: [{ title, args }]` | `cast` | `stdout` |
| `forge` | `sample`, `requires`, `commands` | `forge` in the open project; offers to create `sample` if the file `requires` is missing | `stdout`, `status` (`pass` or `fail`) |
| `lifecycle` | none | A transfer held in the mempool, then mined | `pending` |
| `foundation` | `view`: `hash`, `search`, `keys`, `signature`, `nonce`, `seed`, `derive`, `leak`, `merkle`, `twins`, `header` or `chain`; `values`?: starting texts by field, such as `first` and `second` (`hash`), `text` and `zeros` (`search`), `key`, `message` and `received` (`signature`), `leaves` and `scheme` (`merkle`) | A calculation in the app, without a node | `bytes`, `differ` (`hash`); `expected`, `tries` (`search`); `recovered` (`signature`); `found` (`nonce`); `last` (`seed`); `parent` (`leak`); `proof`, `root` (`merkle`); `same` (`twins`); `zeros`, `valid` (`header`); `again` (`chain`) |
| `lab` | `lab`: `bitcoin`, `ethereum` or `accounts`; `view`: one of those in `ui/src/panels/learn-<lab>*.tsx`; `values`?, `anvil`? | A built-in experiment | see there |
| `consensus` | none | Link to the consensus model | |

In `cast` and `forge` arguments, `$rpc` is the node URL and `$account0`, `$account1`, … are its unlocked accounts. A line is split on spaces; quote arguments that contain spaces or parentheses.

### The contract widget

`setup` is run in order when the learner presses Deploy:

```json
[{ "deploy": "Token", "as": "token", "args": ["Demo", "DMO"] },
 { "on": "token", "fn": "mint", "args": ["$account0", "100"], "from": 0 },
 { "on": "token", "value": "1 ether" }]
```

- `deploy` names a lab contract or one from the open project; `as` names the instance.
- `on` with `fn` calls it; `on` with only `value` sends ether.
- `args` are strings (arrays and tuples as JSON). `$token` is that instance's address, `$account1` an account.
- `from` is an account index, `value` an amount such as `"5 ether"`.

`calls` are the buttons offered: `{ "title", "on", "fn", "args"?, "value"?, "from"? }`.

`watch` lists state to show before and after each call: `{ "label", "on", … }` with one of `"slot": "0"`, `"mapping": { "slot": "3", "key": "$account1" }`, `"array": { "slot": "4", "index": "0" }`, `"view": "balanceOf"` (plus `args`), or `"balance": true`. `"unit": "wad"` formats a view result with 18 decimals.

## Trace decoders

```json
"decoders": [{
  "name": "WETH9",
  "addresses": ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"],
  "abi": ["function deposit() payable", "event Deposit(address indexed dst, uint256 wad)"]
}]
```

| Field | Meaning |
| --- | --- |
| `name` | 1 to 60 plain characters. Shown as the claimed name of the addresses |
| `addresses` | Optional. With addresses, the ABI is for data of those, and is tried before ABIs without addresses; without, it is for any data |
| `abi` | Human-readable signatures (`function`, `event`, `error`) or JSON ABI items. An entry that cannot be read is skipped and reported in Settings |

Decoders apply once the plugin is enabled, in call trees and transactions (calls, return values, events, revert reasons). Events carry the `plugin` mark, and a revert reason ends with the plugin's name. A plugin's names are claims by its author, not something read from the chain.

**Which ABI decodes.** The first that fits, in this order: the contract the address is known to be (your deployment, or the contract of your label), your project's ABIs (and those of an imported experiment), a plugin's ABI that lists this address, the built-in labs, then a plugin's ABI without addresses. So a plugin never overrides your project, even for an address the plugin lists.

**Names of addresses.** Your own labels, recognised deployments and test accounts always win. Otherwise a plugin's name is shown with a small `plugin` mark and the short (or full) address beside it, and its tooltip names the plugin by its folder name.

**Contract names.** `Contract.function` is shown only for a contract the address is known to be. When only the selector says what is being called, the heading is the address followed by the function, and the tooltip of the function says whose ABI the name comes from.

## Views

```json
"views": [{ "id": "balances", "title": "Balances", "file": "balances.html" }]
```

A view is one HTML file with its CSS and JavaScript inline, shown in the **Plugin views** panel. `id` and the plugin's folder name may use letters, digits, `.`, `-` and `_`. A file is at most 2 MB, because every listing reads and hashes them all; a plugin has at most 8 views, and `file` must be a regular file inside the folder: no `..`, no symbolic links. See [`balances.html`](../examples/plugins/hello-studio/balances.html).

A view starts when the user presses *Start this view*, once in each session.

### What a view can and cannot do

| It can | It cannot |
| --- | --- |
| Read the connected node through an allow-list of methods | Call any other method, or sign or send anything itself |
| See project and deployed contract ABIs, address labels, account addresses and the selection | Read or write files, start programs, or call the backend |
| Open panels, and ask to send a transaction, which the user confirms each time | Reach the app's window, storage or cookies |
| Run its own inline scripts and styles, and `data:` images and fonts | Load anything from the network, open windows, submit forms or move the app |

A view is reloaded when its tab has been hidden, so keep no state you cannot rebuild.

### API, version 1

The app defines `window.studio` before your file runs. Every call returns a promise that rejects with an `Error`.

| Call | Result |
| --- | --- |
| `studio.rpc(method, params)` | The node's answer. Methods: `eth_accounts`, `eth_blockNumber`, `eth_call`, `eth_chainId`, `eth_estimateGas`, `eth_feeHistory`, `eth_gasPrice`, `eth_getBalance`, `eth_getBlockByHash`, `eth_getBlockByNumber`, `eth_getCode`, `eth_getLogs`, `eth_getStorageAt`, `eth_getTransactionByHash`, `eth_getTransactionCount`, `eth_getTransactionReceipt` |
| `studio.contracts()` | `{ contracts: [{ name, abi }], labels: [{ address, name, contract }] }` |
| `studio.selection()` | `{ tx, contract }`, each possibly null |
| `studio.openPanel(id)`, `studio.openTx(hash)` | Shows a panel, or a transaction |
| `studio.send({ to, data, value })` | `value` is wei as a string. The app shows its own dialog, where the user picks the account. Resolves to `{ hash, status }`; rejects if refused |
| `studio.on(event, f)` | `theme` (token values), `selection`, `head` (`{ number, hash }` or null) |

The theme tokens `bg surface raised hover line line-strong text muted faint accent good-text critical-text sans mono` are set as CSS variables on the document, so `var(--surface)` follows the app. The app's fonts are not available inside a view.

Underneath, this is `postMessage`: the view sends `{ studio: 1, id, method, params }` and receives `{ studio: 1, id, ok }` or `{ studio: 1, id, error }`.

## How a view is contained

- The frame has `sandbox="allow-scripts"` only, so its origin is opaque.
- The document comes from its own scheme (`studio-view://`, `/plugin-view/` in the development bridge), not `srcdoc`, which would inherit the app's policy. Its response sets `default-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'` and `sandbox allow-scripts`.
- The app's policy allows frames only from that scheme, which is what stops a view from navigating its frame to a server.
- The app listens only to the frame it made, checked by source window and origin, and the backend enforces the list of chain methods.
- Tauri's page scripts and invoke key are given to the top frame only.
- In the packaged app the window has no network at all: its proxy is a dead address. This matters because WebKitGTK opens a connection for `<link rel=preconnect>` whatever the CSP says. In the development bridge and under `tauri dev` there is no such proxy, so do not rely on them to contain a view you do not trust: there preconnect, and in Chromium WebRTC, can reach the network.

This is defence in depth, not a proof. A view relies on the browser engine to enforce it, and can still use your CPU and memory. A frame shares its thread with the app, so an endless loop in a view hangs the window; after a restart it does not start again by itself. Scripts cannot use `eval`, `new Function` or WebAssembly.
