#!/usr/bin/env bash
# Runs every sample's tests (in parallel) from temporary copies, so build output never lands in samples/.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
pids=()
for meta in samples/*/sample.json; do
  dir=$(dirname "$meta"); name=$(basename "$dir")
  cp -r "$dir" "$work/$name"; mkdir "$work/$name/lib"; cp -r samples/_lib/* "$work/$name/lib/"
  (cd "$work/$name" && forge test > log 2>&1) & pids+=("$!:$name")
done
rc=0
for p in "${pids[@]}"; do
  if wait "${p%%:*}"; then echo "ok   ${p#*:}: $(tail -1 "$work/${p#*:}/log")"; else rc=1; echo "FAIL ${p#*:}"; cat "$work/${p#*:}/log"; fi
done
exit $rc
