#!/usr/bin/env bash
# Builds dist/*.AppImage inside a pinned Ubuntu 22.04 container (Podman or Docker).
#   --with-foundry     also bundle a pinned, checksum-verified Foundry release (much larger file)
#   --arch <arch>      x86_64 or aarch64; default: this machine's. Another one needs emulation.
# Environment: SOURCE_DATE_EPOCH (default: the last commit), UPDATE_INFORMATION (embeds AppImage
# update information and writes a .zsync file), STUDIO_BUILD_IMAGE, STUDIO_VOLUME_PREFIX.
# APT_SNAPSHOT: overrides the date of the Ubuntu archive in packaging/Containerfile; empty takes today's.
# STUDIO_TARGET_VOLUME, STUDIO_SOURCE_MOUNT and STUDIO_TARGET_MOUNT are for verify-reproducible.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker || true)}
[ -n "$engine" ] || { echo "Podman or Docker is required." >&2; exit 1; }
flavor=slim
host=$(uname -m)
arch=$host
while [ $# -gt 0 ]; do
  case $1 in
    --with-foundry) flavor=full ;;
    --arch) arch=${2:-}; shift ;;
    *) echo "Unknown argument: $1. Use --with-foundry or --arch <x86_64|aarch64>." >&2; exit 1 ;;
  esac
  shift
done
case $arch in
  x86_64) platform=linux/amd64 ;;
  aarch64) platform=linux/arm64 ;;
  *) echo "Unsupported architecture '$arch'. Use x86_64 or aarch64." >&2; exit 1 ;;
esac

image=${STUDIO_BUILD_IMAGE:-foundry-studio-build}
volumes=${STUDIO_VOLUME_PREFIX:-foundry-studio}
run_args=()
if [ "$arch" != "$host" ]; then
  [ -e "/proc/sys/fs/binfmt_misc/qemu-$arch" ] || { echo "Building $arch on $host needs QEMU user emulation (the qemu-user-static package), or an $arch machine." >&2; exit 1; }
  image=$image-$arch volumes=$volumes-$arch
  run_args=(--platform "$platform")
fi
build_args=("${run_args[@]}" --build-arg "FOUNDRY_NOTICES=$flavor")
[ -z "${APT_SNAPSHOT+set}" ] || build_args+=(--build-arg "APT_SNAPSHOT=$APT_SNAPSHOT")
epoch=${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct 2>/dev/null || echo 1767225600)}
[ -z "${CARGO_BUILD_JOBS:-}" ] || run_args+=(-e "CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS")

"$engine" build "${build_args[@]}" -t "$image" -f packaging/Containerfile packaging
mkdir -p dist
source_mount=${STUDIO_SOURCE_MOUNT:-/work}
target_mount=${STUDIO_TARGET_MOUNT:-/target}
# Named volumes cache dependencies between builds and keep the host's node_modules/target untouched.
"$engine" run --rm --security-opt label=disable "${run_args[@]}" \
  -v "$PWD:$source_mount" -w "$source_mount" \
  -v "$volumes-node:$source_mount/ui/node_modules" \
  -v "${STUDIO_TARGET_VOLUME:-$volumes-target}:$target_mount" -e CARGO_TARGET_DIR="$target_mount" \
  -v "$volumes-cargo:/opt/cargo/registry" \
  -v "$volumes-cache:/root/.cache" \
  -e FLAVOR="$flavor" -e SOURCE_DATE_EPOCH="$epoch" -e UPDATE_INFORMATION="${UPDATE_INFORMATION:-}" \
  "$image" bash packaging/build-in-container.sh
