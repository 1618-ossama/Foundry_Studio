#!/usr/bin/env bash
# Runs inside the image from packaging/Containerfile; see scripts/build-appimage.sh.
# The result depends only on the sources, the image and SOURCE_DATE_EPOCH.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$PWD
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/target} SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-1767225600}
export LC_ALL=C.UTF-8 TZ=UTC
umask 022
# Keep build directories out of the binary.
export RUSTFLAGS="--remap-path-prefix=$work=/build/src --remap-path-prefix=$CARGO_TARGET_DIR=/build/target --remap-path-prefix=$CARGO_HOME/registry=/build/registry"
export CFLAGS="-ffile-prefix-map=$work=/build/src -ffile-prefix-map=$CARGO_TARGET_DIR=/build/target -ffile-prefix-map=$CARGO_HOME/registry=/build/registry"
arch=$(uname -m)

# Fetches a pinned file unless it is already there, and checks it either way.
fetch() { # sha256 destination url
  if [ ! -f "$2" ]; then
    mkdir -p "$(dirname "$2")"
    curl -fsSL -o "$2.part" "$3"
    mv "$2.part" "$2"
  fi
  echo "$1  $2" | sha256sum -c --quiet - || { echo "Checksum mismatch for $2. Delete it and build again." >&2; exit 1; }
}

# Tauri uses what it finds in its cache instead of downloading, so put only checked files there.
tools=/root/.cache/tauri
while read -r pin_arch sha path url; do
  [ "$pin_arch" = "$arch" ] || continue
  fetch "$sha" "$tools/$path" "$url"
  chmod +x "$tools/$path"
done < packaging/tools.pins
# Tauri's AppImage step also runs an output plugin that upstream only publishes as a moving
# "continuous" build. packaging/appimage.py assembles the image instead, so give it a stub.
stub=$tools/linuxdeploy-plugin-appimage-$arch/linuxdeploy-plugin-appimage.AppImage
mkdir -p "$(dirname "$stub")"
cp packaging/linuxdeploy-plugin-appimage-stub.sh "$stub"
chmod +x "$stub"

# Reinstall only when the lockfile changed. `npm ci` cannot be used directly because
# node_modules is a mount point and it insists on deleting that directory.
if ! cmp -s ui/package-lock.json ui/node_modules/.installed-lock; then
  mkdir -p /root/npm && cp ui/package.json ui/package-lock.json /root/npm/
  (cd /root/npm && npm ci --no-audit --no-fund)
  find ui/node_modules -mindepth 1 -delete
  cp -a /root/npm/node_modules/. ui/node_modules/
  cp ui/package-lock.json ui/node_modules/.installed-lock
fi
(cd ui && npm run build)

config=()
suffix=""
flavor=${FLAVOR:-slim}
if [ "$flavor" = full ]; then
  # File names and hashes are pinned in packaging/foundry.sha256.
  [ "$arch" = x86_64 ] && release=amd64 || release=arm64
  read -r sha tarball < <(grep "linux_$release\.tar\.gz" packaging/foundry.sha256)
  version=$(echo "$tarball" | cut -d_ -f2)
  fetch "$sha" "/root/.cache/$tarball" "https://github.com/foundry-rs/foundry/releases/download/$version/$tarball"
  mkdir -p "$CARGO_TARGET_DIR/foundry"
  tar -xzf "/root/.cache/$tarball" -C "$CARGO_TARGET_DIR/foundry" forge cast anvil chisel
  config=(--config "{\"bundle\":{\"resources\":{\"$CARGO_TARGET_DIR/foundry\":\"foundry\"}}}")
  suffix="-full"
fi

# A directory left by an earlier build would leak its files into this image.
[ ! -d "$CARGO_TARGET_DIR/release/bundle/appimage" ] || find "$CARGO_TARGET_DIR/release/bundle/appimage" -delete
ui/node_modules/.bin/tauri build --bundles appimage "${config[@]}" -- --locked
appdir=$(echo "$CARGO_TARGET_DIR"/release/bundle/appimage/*.AppDir)
version=$(node -p "require('./src-tauri/tauri.conf.json').version")
out="Foundry_Studio-$version$suffix-$arch.AppImage"
mkdir -p dist
python3 -I packaging/licenses.py --appdir "$appdir" --flavor "$flavor" --sources "dist/$out.sources.txt"
# What the build image had installed, so that it can be put together again (see packaging/Containerfile).
{
  echo "# APT_SNAPSHOT=$(sed -n 's#.*snapshot\.ubuntu\.com/ubuntu/\([0-9TZ]*\)/.*#\1#p' /etc/apt/sources.list | head -n 1)"
  dpkg-query -W -f='${binary:Package}=${Version}\n' | sort
} > "dist/$out.packages.txt"
python3 -I packaging/appimage.py pack --appdir "$appdir" --runtime "$tools/runtime-$arch" --out "dist/$out" \
  --update-information "${UPDATE_INFORMATION:-}"
cd dist
sha256sum "$out" > "$out.sha256"
cat "$out.sha256"
