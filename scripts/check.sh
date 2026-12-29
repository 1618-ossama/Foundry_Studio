#!/usr/bin/env bash
# Everything CI runs. Independent parts run in parallel; the browser test runs last.
set -uo pipefail
cd "$(dirname "$0")/.."
logs=$(mktemp -d); trap 'rm -rf "$logs"' EXIT
cargo build --locked --quiet || exit 1
declare -A jobs
run() { local name=$1; shift; ("$@") > "$logs/$name" 2>&1 & jobs[$name]=$!; }
run core       cargo test --locked -- --show-output
run clippy     cargo clippy --locked --all-targets -- -D warnings
run format     cargo fmt --check
run samples    scripts/test-samples.sh
run typecheck  npm --prefix ui run typecheck
run unit       npm --prefix ui test
rc=0
report() { if [ "$2" = 0 ]; then echo "ok   $1"; grep -h SKIPPED "$logs/$1" | sed "s/^/     /"; else rc=1; echo "FAIL $1"; tail -200 "$logs/$1"; fi; }
for name in "${!jobs[@]}"; do wait "${jobs[$name]}"; report "$name" $?; done
# The longest part, so each suite is reported as it ends.
npm --prefix ui run e2e 2>&1 | tee "$logs/browser" | grep --line-buffered -E '^(ok|FAIL) '
report browser "${PIPESTATUS[0]}"
exit $rc
