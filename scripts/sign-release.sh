#!/usr/bin/env bash
# Signs the AppImages in a directory with a key from your GnuPG keyring, then their checksum files.
#   GPG_KEY_ID=<fingerprint> scripts/sign-release.sh [dist]
# Optional: GPG_PASSPHRASE. The key never enters the build container. Needs python3 and gpg;
# .zsync files are remade with zsyncmake, from the build image if this machine lacks it.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
dir=$(cd "${1:-$repo/dist}" && pwd)
: "${GPG_KEY_ID:?Set GPG_KEY_ID to the signing key in your GnuPG keyring.}"
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git -C "$repo" log -1 --format=%ct 2>/dev/null || echo 1767225600)}

shopt -s nullglob
images=("$dir"/*.AppImage)
[ ${#images[@]} -gt 0 ] || { echo "No AppImage in $dir. Build one first." >&2; exit 1; }
for image in "${images[@]}"; do
  name=$(basename "$image")
  had_zsync=
  [ ! -e "$image.zsync" ] || had_zsync=1
  python3 -I "$repo/packaging/appimage.py" sign "$image"
  if [ -n "$had_zsync" ] && [ ! -e "$image.zsync" ]; then
    engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker)}
    touch -d "@$SOURCE_DATE_EPOCH" "$image"
    "$engine" run --rm --security-opt label=disable -v "$dir:/dist" -w /dist -e TZ=UTC \
      "${STUDIO_BUILD_IMAGE:-foundry-studio-build}" zsyncmake -u "$name" -f "$name" -o "$name.zsync" "$name"
  fi
  python3 -I "$repo/packaging/appimage.py" verify "$image"
  (
    cd "$dir"
    sha256sum "$name" > "$name.sha256"
    printf '%s' "${GPG_PASSPHRASE:-}" | gpg --batch --yes ${GPG_PASSPHRASE:+--pinentry-mode loopback --passphrase-fd 0} \
      --local-user "$GPG_KEY_ID" --armor --detach-sign --output "$name.sha256.asc" "$name.sha256"
  )
done
