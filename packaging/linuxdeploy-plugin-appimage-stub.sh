#!/bin/bash
# Stands in for linuxdeploy's AppImage output plugin; see packaging/build-in-container.sh.
case "${1:-}" in
  --plugin-api-version) echo 0 ;;
  --plugin-type) echo output ;;
  # Tauri only needs the file to exist. The real image is made from the AppDir afterwards.
  *) echo "The image is assembled by packaging/appimage.py" > "${OUTPUT:-${LDAI_OUTPUT:?}}" ;;
esac
