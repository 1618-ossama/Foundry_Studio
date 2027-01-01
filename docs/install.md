# Install, configure, troubleshoot

## Requirements

- x86-64 Linux with glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 36 or later) and a graphical session. The files for ARM (`aarch64`) are experimental.
- Foundry, unless you use the `-full` AppImage. Tested with 1.11.0; 1.10 works too. Other releases often work; *Settings* says so if yours is of another line.
- Internet only for: downloading a Solidity compiler the first time a version is needed, and forking a remote chain. The labs and experiments ship precompiled and work offline.

## Install

1. Download the AppImage and its `.sha256` file, then verify: `sha256sum -c Foundry_Studio-*.sha256`. If the release is signed, check the signature too: see [releasing.md](releasing.md#signing).
2. `chmod +x` it and run it.

For a menu entry and icon, use a tool such as AppImageLauncher or Gear Lever; the image carries its desktop file and icon.

**Foundry.** Follow the official instructions at <https://getfoundry.sh>, then choose *Settings → Recheck*. The app never runs a remote install script for you. If `foundryup` is already installed, *Settings* can run it to update; stop the local node first. It can take several minutes and can be cancelled.

**SMT solver, optional.** Only symbolic testing needs one: `sudo apt install z3`, `sudo dnf install z3` or `sudo pacman -S z3`. cvc5, Bitwuzla, Yices and Boolector are found, too, but only Z3 has been tested.

**Medusa and Echidna, optional.** *Tests* uses them if they are in `PATH`: take [Medusa](https://github.com/crytic/medusa/releases) or [Echidna](https://github.com/crytic/echidna/releases), and `pipx install crytic-compile`, which both need. Tested with Medusa 1.5.1 and 1.6.0, and with Echidna 2.4.0.

**Slither, optional.** The Security panel uses it if it is installed: `pipx install slither-analyzer`.

## Which Foundry is used

First match wins, for each tool separately:

1. The directory set in *Settings*.
2. `$FOUNDRY_DIR/bin`, by default `~/.foundry/bin`.
3. `PATH`.
4. The copy bundled in a `-full` AppImage.

Desktop launchers often do not load your shell profile, which is why `~/.foundry/bin` is checked explicitly.

## Where data lives

`~/.local/share/io.github.1618-ossama.foundry-studio/` holds settings, layouts, saved scenarios and `plugins/`. Delete it to reset the app. Projects are ordinary Foundry projects wherever you put them.

## Security

- The backend runs `forge`, `cast`, `anvil` and `chisel`, and when you ask for it `foundryup`, an SMT solver, Slither, Medusa or Echidna. Arguments are passed directly, never through a shell. The integrated terminal is a normal shell with your permissions. It asks for trust before it opens in a project.
- **A project's `.env`.** Foundry loads it before it starts other programs. For variables such as `PATH`, `LD_*` and `GIT_*`, which could change which program is started or what it loads, the app sets its own values first, and these win. A terminal does not do that, nor does the app do it for other variables, such as those for a proxy.
- Anvil listens on 127.0.0.1 only.
- File operations are confined to the open project, including through symlinks.
- **Projects run code.** Building, testing and scanning run what a folder contains. A project the app did not make does none of that until you have said that you trust it; reading and editing always work. The question names what its settings ask for beyond the usual: a compiler or symbolic solver of its own (also one named for some paths only, or an adapter for another language), `ffi`, writing files, folders that Forge would empty, comments in the source that give tests more than the settings do, Git settings that run programs, variables in its `.env` that can change how programs start. If they later ask for something new, by whatever file, you are asked again. Trust is all or nothing, not a sandbox: a trusted project can do whatever its code can.
- **Arguments are public.** Every user of a computer can read the arguments of running programs. The addresses of nodes and forks, which often hold a key, are kept out of them. A private key given to Cast and a mnemonic given to Anvil are not: use test keys only.
- Anvil's accounts use publicly known keys. Never send real funds to them. Private keys passed to Cast are hidden from the output log and from copied commands.
- Nothing of a plugin is used until you enable it, and changing its files turns it off again. Its commands run with your rights, like those you type. Its panels are code: they run in a sandboxed frame without files, programs or network, and only when you start them. One that loops without end hangs the window. That containment is the browser engine's: enable only plugins you trust.
- An experiment file from someone else is checked before it is loaded and never writes into a project, but its contracts and notes are whatever its author chose.
- Saved node configurations are plain text, including a fork URL and any API key in it. Only your user can read the files.

## Troubleshooting

| Symptom | What to do |
|---|---|
| `dlopen(): error loading libfuse.so.2` | Install FUSE 2 (`libfuse2` or `libfuse2t64`), or run with `--appimage-extract-and-run`. |
| Blank or flickering window | Try `WEBKIT_DISABLE_COMPOSITING_MODE=1 ./Foundry_Studio-*.AppImage`. The DMABUF renderer is already off by default; set `WEBKIT_DISABLE_DMABUF_RENDERER=0` to turn it back on. |
| "forge was not found" | *Settings* shows where the app looked. Set the directory there. |
| "Port 8545 is already in use" | Leave the port blank to pick a free one, or attach to the node already running there. The app asks before it sends anything to a node it did not start. |
| Build fails offline | The project needs a compiler you do not have. *Settings* lists installed versions; set `solc` in `foundry.toml` to one of them. |
| No opcode steps in the debugger | The node must support `debug_traceTransaction` with steps. The app's own Anvil does, and so does any Anvil from 1.11 on; when attaching to an older one, start it with `--steps-tracing`. |
| Anvil still running afterwards | Closing the window, logging out and `kill` all stop it. Only a crash or `kill -9` cannot: end the `anvil` process yourself. |
| "Too large to record memory" in the debugger | Memory is copied at every step, so long runs are traced without it. Very long ones show only their first steps; the outcome and gas are always those of the whole run. |
| Panels in a strange place | <kbd>Ctrl</kbd>+<kbd>K</kbd>, then "Reset … layout". |
