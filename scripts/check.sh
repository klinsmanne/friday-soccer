#!/usr/bin/env bash
# Every check in one command. Exits non-zero if anything fails.
# The parts don't depend on each other (each makes its own database), so they run side by side.
# The browser checks need Playwright; without it they are skipped, and the last line says so.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/local-db.sh
logs="$(mktemp -d)"; trap 'rm -rf "$logs"' EXIT
names=(); pids=()
part() { names+=("$1"); "${@:2}" >"$logs/$1" 2>&1 & pids+=($!); }
part guardrails node tests/guardrails_test.mjs
part rules bash tests/run.sh
part upgrade bash tests/upgrade.sh
part server node --import ./tests/cf-stub.mjs tests/server_test.mjs
part security bash tests/security.sh
part simulate bash tests/simulate.sh
last="ALL CHECKS PASSED"; browser=
if node -e "require('playwright')" 2>/dev/null; then browser=1
elif [ -n "${CI:-}" ]; then last="FAILED: Playwright is not installed, so the browser checks can't run"
else last=$'Playwright is not installed: SKIPPED the browser checks\nALL OTHER CHECKS PASSED'; fi
failed=
collect() { for i in "${!pids[@]}"; do ok=1; wait "${pids[$i]}" || ok=; cat "$logs/${names[$i]}"; [ -n "$ok" ] || failed="$failed ${names[$i]}"; done; names=(); pids=(); }
collect
# These two open a browser, so they start once the rest is done.
part attacks bash tests/attacks.sh
if [ -n "$browser" ]; then part browser bash tests/browser.sh; fi
collect
# Speed runs alone, because anything beside it would make the app look slow.
if [ -n "$browser" ]; then part speed bash tests/speed.sh; collect; fi
if [ -n "$failed" ]; then echo "FAILED:$failed"; exit 1; fi
echo "$last"
[[ "$last" != FAILED* ]]
