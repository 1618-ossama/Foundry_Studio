#!/usr/bin/env bash
# Downloads the source of the copyleft parts of the AppImages, to be published next to them (LGPL, MPL):
# Ubuntu libraries, crates, and for -full Foundry and libusb. Reads the *.sources.txt files a build writes,
# whose lines are "<Ubuntu source package> <version>" or "url <sha256 or -> <file name> <url>".
#   scripts/collect-sources.sh [dist]      writes <dist>/copyleft-sources.tar
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
dir=$(cd "${1:-$repo/dist}" && pwd)
engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker)}
base=$(sed -n 's/^ARG BASE=//p' "$repo/packaging/Containerfile")
# The builds take their packages from a dated snapshot, which still has versions the archive has dropped.
snapshot=${APT_SNAPSHOT-$(sed -n 's/^ARG APT_SNAPSHOT=//p' "$repo/packaging/Containerfile")}
shopt -s nullglob
lists=("$dir"/*.sources.txt)
[ ${#lists[@]} -gt 0 ] || { echo "No *.sources.txt in $dir. Build an AppImage first." >&2; exit 1; }

sort -u "${lists[@]}" | "$engine" run --rm -i --security-opt label=disable -v "$dir:/dist" -e APT_SNAPSHOT="$snapshot" "$base" bash -euc '
  sed -n "s/^deb /deb-src /p" /etc/apt/sources.list > /etc/apt/sources.list.d/source.list
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -qq -y --no-install-recommends ca-certificates curl >/dev/null
  if [ -n "$APT_SNAPSHOT" ]; then
    # In addition to the live archive: builds without the snapshot (arm64) have newer versions.
    sed -n -E "s#^deb http://(archive|security)\.ubuntu\.com/ubuntu/?#deb-src https://snapshot.ubuntu.com/ubuntu/$APT_SNAPSHOT/#p" \
      /etc/apt/sources.list >> /etc/apt/sources.list.d/source.list
    apt-get update -qq
  fi
  mkdir /tmp/sources && cd /tmp/sources
  while read -r name version file url; do
    if [ "$name" = url ]; then
      # Here the fields are: url <sha256> <file name> <url>.
      curl -fsSL --retry 3 -o "$file" "$url"
      [ "$version" = - ] || echo "$version  $file" | sha256sum -c --quiet -
    elif [ -n "$name" ]; then
      apt-get source -qq --download-only "$name=$version" < /dev/null || {
        echo "The archive no longer has $name $version: https://launchpad.net/ubuntu/+source/$name/$version" >&2
        exit 1
      }
    fi
  done
  tar --sort=name --owner=0 --group=0 --numeric-owner -cf /dist/copyleft-sources.tar .
'
ls -l "$dir/copyleft-sources.tar"
