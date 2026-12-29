# Releasing

## Publish a version

1. Set the version in `src-tauri/tauri.conf.json`, `Cargo.toml` and `ui/package.json`, and commit.
2. Push the tag `v<version>`. `.github/workflows/release.yml` runs the checks, builds and tests the AppImages, builds each a second time to compare ([below](#reproducible-builds)), and creates a **draft** release. Nothing is public yet. The draft's text says that the aarch64 files are experimental and names any that are missing because their job failed.
3. Read the notices and the list below, then publish the draft.

The workflow runs only on version tags, so pull requests and forks never see the secrets. Create a GitHub environment called `release` with required reviewers, keep the secrets in it, and restrict who may push `v*` tags.

The repository names its objects with SHA-256, not SHA-1. Git reads it from version 2.29 on, and workflows need `actions/checkout` 6.0.3 or later.

| Setting | Kind | Effect when absent |
|---|---|---|
| `GPG_PRIVATE_KEY` (ASCII armored) | Secret | The release is unsigned, with a warning |
| `GPG_PASSPHRASE` | Secret | Use only with a protected key |
| `UPDATE_INFORMATION` | Repository variable | No update information and no `.zsync` file |

## Signing

```sh
GPG_KEY_ID=<fingerprint> scripts/sign-release.sh dist
```

Each AppImage gets an embedded signature (`.sha256_sig` and `.sig_key`, as appimagetool writes them), a new `.sha256`, and a signature of that file, `.sha256.asc`. The key stays in your GnuPG keyring; it is never passed into the build container.

To verify a download, get the public key's fingerprint from somewhere you trust, import the key, then:

```sh
gpg --verify Foundry_Studio-*.sha256.asc && sha256sum -c Foundry_Studio-*.sha256
python3 packaging/appimage.py verify Foundry_Studio-*.AppImage   # the embedded signature
```

The key inside the file proves nothing by itself: whoever replaces the file can replace the key.

## Delta updates

`UPDATE_INFORMATION` is written into the image and a `.zsync` file is made next to it. It takes the forms of the [AppImage specification](https://github.com/AppImage/AppImageSpec/blob/master/draft.md#update-information); `{file}` stands for the file's name, for example `zsync|<base URL>/{file}.zsync`. There is no hosting location yet, so it is unset and the app does not update itself. With GitHub releases, the `gh-releases-zsync` form needs a pattern per flavour and architecture, so one value for all four files is not enough.

## Reproducible builds

```sh
scripts/verify-reproducible.sh                  # two release builds, compared byte for byte
scripts/verify-reproducible.sh --with-foundry
scripts/verify-reproducible.sh --against dist   # one more build, compared with the one in dist/
```

The second build uses other source and target paths, file times and umask, and `SOURCE_DATE_EPOCH` (default: the last commit's time).

**What the release workflow proves:** each job that builds a published file builds it again with `--against`, so every published AppImage, slim and `-full`, was made twice from the same sources and build image **on the same machine** and came out identical. It does not prove that another machine, or an image built on another day, gives the same file. The comparison is made before signing: a signed AppImage differs from the compared one in its `.sha256_sig` and `.sig_key` sections, and has its own `.sha256` and `.zsync`.

**The build image** can be put together again only in part:

- The Ubuntu base is pinned by digest; Node, rustup, the Foundry programs and their source, and the AppImage tools by version and SHA-256; the Rust toolchain by version.
- On x86-64, apt takes its packages from the [Ubuntu snapshot](https://snapshot.ubuntu.com) of the date `APT_SNAPSHOT` in `packaging/Containerfile`, and upgrades what the base image brought to that date too. On aarch64 it takes whatever 22.04 offers that day.
- Every build writes the installed packages and their versions to `<AppImage>.packages.txt`, which is published with it.

Keep the released build image if you must be sure of reproducing a release byte for byte.

**Move `APT_SNAPSHOT` on** before a release when Ubuntu has published security updates for libraries that ship (WebKitGTK above all, see <https://ubuntu.com/security/notices>): a pinned date otherwise ships old libraries for as long as it stays. `APT_SNAPSHOT= scripts/build-appimage.sh` builds without the snapshot.

`packaging/appimage.py` assembles the image itself: `mksquashfs` with fixed times and root ownership, and the type2-runtime pinned in `packaging/tools.pins`. linuxdeploy and AppRun are pinned there too.

## aarch64

`scripts/build-appimage.sh --arch aarch64` on an aarch64 machine, or on x86-64 with QEMU user emulation registered. **No aarch64 build has been run yet**: the hashes are pinned from the publishers' listings, but nothing has executed them. The workflow builds it on `ubuntu-24.04-arm` and does not fail the release if that job fails; the draft then says which file is missing. The workflow's test runs in a virtual display only, so test the file on real hardware before you publish it.

## Licences

Every build writes `usr/share/doc/foundry-studio/THIRD-PARTY-NOTICES.txt` into the image (*Settings → Third-party notices*). It starts with the licences that forbid redistribution or put conditions on it. Before publishing, check:

- **LGPL** (WebKitGTK, JavaScriptCore, GTK, GLib, GStreamer and more, libfuse inside the AppImage runtime, and libusb inside the bundled `forge` and `cast`): the source must be offered. The workflow attaches `copyleft-sources.tar` (`scripts/collect-sources.sh`) to the draft; keep it with the binaries. It holds the Ubuntu sources, the MPL crates, and for `-full` libusb (the `libusb1-sys` crate) and the Foundry source it was built into. It does not include the runtime's source, which is at <https://github.com/AppImage/type2-runtime/tree/20251108>. Users can replace a shared library by unpacking the image with `--appimage-extract`; libusb is linked statically, so replacing it means rebuilding Foundry.
- **GPL** named by an Ubuntu copyright file: it usually covers build tools only. Confirm that for each entry.
- **MPL** Rust crates: unmodified; their source is in the same archive.
- **OFL** (IBM Plex) and **CC-BY** (the icon font inside Monaco): keep the notices.
- **Vendored code** (C libraries inside crates, such as libsecp256k1): its licence files are listed under the crate. A file there that names the GPL may be one of two licences on offer; read it.
- **Declared, but without a text in this file**, at the top of the notices: add the text or decide that it may ship.

### The bundled Foundry (`-full`)

The notices list the Rust crates of `forge`, `cast`, `anvil` and `chisel`. The `foundry` stage of `packaging/Containerfile` takes them from the source of the bundled version: its `Cargo.lock` and `cargo metadata`, with the features of Foundry's [release workflow](https://github.com/foundry-rs/foundry/blob/v1.11.0/.github/workflows/release.yml) (`aws-kms,gcp-kms,turnkey,cli,asm-keccak,js-tracer,base,monad,optimism`, plus `jemalloc` on x86-64). It assumes that the published tarballs are that workflow's builds for `x86_64-unknown-linux-gnu` and `aarch64-unknown-linux-gnu`. The list is a superset: the programs themselves are not inspected, except that their symbols say which of them contain libusb (`forge` and `cast`).

A new Foundry version needs both `packaging/foundry.sha256` and that stage changed; the build stops if their versions differ. The first build of the image afterwards downloads all of Foundry's dependencies.

This is an engineering aid, not legal advice.

## Moving to another release of Foundry

1. Unpack it into a folder of its own as `<folder>/bin`, and check its checksum. Never replace the installed one for this.
2. Run everything against both releases: `scripts/check.sh` as it is, and once with `FOUNDRY_DIR=<folder> PATH=<folder>/bin:$PATH`. With Medusa, Echidna, crytic-compile and Slither in `PATH` and `BITCOIN_BIN` set, nothing is skipped.
3. Look for what changes without a test failing: new settings that name a program or a path (`trust.rs`), new Cast commands that sign, send or compile (`attached.rs`, `trust.rs`), folders that `forge clean` empties, how gas is counted, and the numbering of coverage arms (`cov-model.ts`).
4. Then raise `TESTED` in `toolchain.rs`, the version, commit and checksums in `packaging/`, and the workflows. `sameLine` in `Settings.tsx` says which older line still counts as known.
