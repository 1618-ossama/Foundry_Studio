#!/usr/bin/env bash
# Everything CI runs. Independent parts run in parallel; the browser test runs last.
# `check.sh core` leaves out the browser test, `check.sh browser` runs nothing else, and PART=1/4 a quarter of it.
set -uo pipefail
cd "$(dirname "$0")/.."
logs=$(mktemp -d); trap 'rm -rf "$logs"' EXIT
what=${1:-all}
cargo build --locked --quiet || exit 1
declare -A jobs
run() { local name=$1; shift; ("$@") > "$logs/$name" 2>&1 & jobs[$name]=$!; }
if [ "$what" != browser ]; then
  run core       cargo test --locked -- --show-output
  run clippy     cargo clippy --locked --all-targets -- -D warnings
  run format     cargo fmt --check
  run samples    scripts/test-samples.sh
  run typecheck  npm --prefix ui run typecheck
  run unit       npm --prefix ui test
fi
rc=0
report() { if [ "$2" = 0 ]; then echo "ok   $1"; grep -h SKIPPED "$logs/$1" | sed "s/^/     /"; else rc=1; echo "FAIL $1"; tail -200 "$logs/$1"; fi; }
for name in "${!jobs[@]}"; do wait "${jobs[$name]}"; report "$name" $?; done
[ "$what" = core ] && exit $rc
# The longest part, so each suite is reported as it ends.
npm --prefix ui run e2e 2>&1 | tee "$logs/browser" | grep --line-buffered -E '^(ok|FAIL) '
report browser "${PIPESTATUS[0]}"
exit $rc
