# Dependencies and licences

Exact versions are in `Cargo.lock` and `ui/package-lock.json`. The complete list with licence texts is generated for each AppImage (*Settings → Third-party notices*); [releasing.md](releasing.md#licences) says what to check before publishing. It includes the crates compiled into the bundled Foundry and the licences of code that crates vendor.

| Component | Used for | Licence | Shipped |
|---|---|---|---|
| Foundry (forge, cast, anvil, chisel) | Execution engine | MIT / Apache-2.0 | Only in `-full` |
| libusb (inside `forge` and `cast`) | Hardware wallets | LGPL-2.1-or-later | Only in `-full`, statically linked |
| forge-std | Test library in new projects | MIT / Apache-2.0 | Yes, source |
| Tauri, wry, tao | Window and IPC | MIT / Apache-2.0 | Yes |
| WebKitGTK, GTK 3 and their libraries | Web view | LGPL-2.1 and similar | Yes, unmodified shared libraries from Ubuntu 22.04 |
| portable-pty | Terminals | MIT | Yes |
| ureq, rustls | JSON-RPC client | MIT / Apache-2.0 / ISC | Yes |
| serde, thiserror, include_dir, base64, libc | Backend support | MIT / Apache-2.0 | Yes |
| bitcoin, secp256k1 | Transactions and signatures in the Script stepper | CC0-1.0; libsecp256k1 MIT | Yes |
| React, zustand | UI and state | MIT | Yes |
| Dockview | Dockable panels | MIT | Yes |
| Monaco editor | Code editor | MIT | Yes |
| xterm.js | Terminal emulator | MIT | Yes |
| React Flow, dagre | Diagrams | MIT | Yes |
| viem | ABI encoding and decoding | MIT | Yes |
| @noble/curves, @noble/hashes, @scure/base, bip32, bip39 | Keys, signatures and seed phrases in *Foundations* | MIT | Yes |
| marked | Markdown | MIT | Yes |
| IBM Plex | Typeface | OFL-1.1 | Yes |
| Codicons (inside Monaco) | Editor icons | CC-BY-4.0 | Yes |
| AppImage type2-runtime | Starts the AppImage | MIT; statically links libfuse (LGPL-2.1) | Yes |
| AppRun, linuxdeploy GTK hook | Launch scripts | MIT | Yes |
| Vite, TypeScript, Vitest, Playwright | Build and test | MIT / Apache-2.0 | No |

**Bitcoin Core** (MIT) is not bundled, except for its test vectors in the source. The *Bitcoin* workspace runs the copy the user has installed.

**solc** is GPL-3.0. It is not bundled; Forge downloads it from the official repository when needed.
