#!/usr/bin/env bash
# Launches a built AppImage in the build container (virtual display) and drives it end to end.
# Usage: scripts/test-appimage.sh dist/<file>.AppImage     Screenshots go to dist/shots.
# ONLY=everything|dialogs|closing runs one of the three sessions.
set -euo pipefail
cd "$(dirname "$0")/.."
engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker)}
image=$(realpath "$1")
mkdir -p dist/shots
args=()
# The slim image needs a Foundry; lend it the host's, and its compilers. The full one must prove that it
# brings its own, and that a first build fetches the compiler.
if [[ "$image" != *-full-* ]]; then
  foundry=$(dirname "$(realpath "$(command -v forge)")")
  args+=(-v "$foundry:/root/.foundry/bin:ro")
  compilers=${XDG_DATA_HOME:-$HOME/.local/share}/svm
  if [ -d "$compilers" ]; then args+=(-v "$compilers:/root/.local/share/svm:ro"); fi
fi
"$engine" run --rm --security-opt label=disable "${args[@]}" \
  -v "$image:/app.AppImage:ro" -v "$PWD/dist/shots:/shots" \
  -v "$PWD/packaging/test-in-container.mjs:/test.mjs:ro" -v "$PWD/packaging/xdo.c:/xdo.c:ro" \
  -e ONLY="${ONLY:-}" -e CI="${CI:-}" -e LANG=C.utf8 \
  "${STUDIO_BUILD_IMAGE:-foundry-studio-build}" timeout "$([ -n "${CI:-}" ] && echo 2400 || echo 480)" dbus-run-session -- xvfb-run -a -s "-screen 0 1480x920x24" node /test.mjs /app.AppImage
