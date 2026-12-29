#!/usr/bin/env bash
# Builds the AppImage twice from the same sources and compares the results byte for byte.
# The second build differs in things that must not matter: source and target paths, file
# modification times and permissions. Both start with an empty target directory; downloads are cached.
#   scripts/verify-reproducible.sh [--against <dir>] [arguments for build-appimage.sh]
# Takes two full release builds. Leaves the verified build in dist/, or exits 1 and keeps the work
# directory if the two differ.
# With --against, the files a build has already written to <dir> are the first of the two: only the
# second is built, with the same build image, and compared with them. The release workflow does this to
# the files it publishes (before they are signed). <dir> is left as it was.
set -euo pipefail
cd "$(dirname "$0")/.."

engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker || true)}
[ -n "$engine" ] || { echo "Podman or Docker is required." >&2; exit 1; }
prefix=${STUDIO_VOLUME_PREFIX:-foundry-studio}
against=
if [ "${1:-}" = --against ]; then
  against=$(cd "${2:?--against needs a directory}" && pwd)
  shift 2
fi
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct 2>/dev/null || echo 1767225600)}

work=$(mktemp -d "${TMPDIR:-/tmp}/studio-repro.XXXXXX")
targets=("$prefix-verify-a" "$prefix-verify-b")
cleanup() { "$engine" volume rm -f "${targets[@]}" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

build() { # name source-mount target-mount volume, then build-appimage.sh arguments
  local name=$1 source_mount=$2 target_mount=$3 volume=$4
  shift 4
  mkdir "$work/$name"
  git ls-files -z --cached --others --exclude-standard |
    while IFS= read -r -d '' f; do [ ! -e "$f" ] || printf '%s\0' "$f"; done |
    xargs -0 cp -P --parents -t "$work/$name"
  if [ "$name" != a ]; then
    find "$work/$name" -type f -exec touch -d '2001-02-03 04:05:06' {} +
    chmod -R go= "$work/$name"
  fi
  echo "Build $name: sources at $source_mount, target at $target_mount"
  if ! STUDIO_VOLUME_PREFIX=$prefix STUDIO_TARGET_VOLUME=$volume STUDIO_SOURCE_MOUNT=$source_mount \
    STUDIO_TARGET_MOUNT=$target_mount "$work/$name/scripts/build-appimage.sh" "$@" > "$work/$name.log" 2>&1; then
    tail -40 "$work/$name.log" >&2
    echo "Build $name failed. Full log: $work/$name.log" >&2
    exit 1
  fi
}

if [ -z "$against" ]; then
  build a /work /target "${targets[0]}" "$@"
fi
build b /srv/elsewhere/source /var/tmp/other-target "${targets[1]}" "$@"

b=$(echo "$work"/b/dist/*.AppImage)
a="${against:-$work/a/dist}/$(basename "$b")"
[ -f "$a" ] || { echo "There is no $a to compare with." >&2; exit 1; }
sha256sum "$a" "$b"
status=0
for suffix in "" .sources.txt .packages.txt .zsync; do
  [ -e "$a$suffix" ] || [ -e "$b$suffix" ] || continue
  cmp "$a$suffix" "$b$suffix" || status=1
done
if [ "$status" = 0 ]; then
  [ -n "$against" ] || { mkdir -p dist && cp -p "$work"/a/dist/* dist/; }
  echo "Reproducible: the two builds are identical."
  rm -rf "$work"
  exit 0
fi

# Say where they differ. The file system starts where the runtime's ELF file ends.
for side in a b; do
  if [ "$side" = a ]; then image=$a; mkdir -p "$work/a"; else image=$b; fi
  offset=$(python3 -I -c 'import struct,sys; h=open(sys.argv[1],"rb").read(64); e,n=struct.unpack_from("<HH",h,0x3a); print(struct.unpack_from("<Q",h,0x28)[0]+e*n)' "$image")
  if command -v unsquashfs >/dev/null; then
    unsquashfs -q -n -o "$offset" -d "$work/$side/root" "$image" >/dev/null
  fi
done
[ ! -d "$work/a/root" ] || diff -rq --no-dereference "$work/a/root" "$work/b/root" >&2 || true
echo "NOT reproducible. Both builds are kept in $work" >&2
exit 1
