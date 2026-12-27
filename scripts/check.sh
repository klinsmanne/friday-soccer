#!/usr/bin/env bash
# Every check in one command. Exits non-zero if anything fails.
# The browser checks need Playwright; without it they are skipped, and the last line says so.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/local-db.sh
bash tests/run.sh
node --import ./tests/cf-stub.mjs tests/server_test.mjs
bash tests/security.sh
bash tests/attacks.sh
bash tests/simulate.sh
if node -e "require('playwright')" 2>/dev/null; then
  bash tests/browser.sh
  echo "ALL CHECKS PASSED"
elif [ -n "${CI:-}" ]; then
  echo "FAILED: Playwright is not installed, so the browser checks can't run"; exit 1
else
  echo "Playwright is not installed: SKIPPED the browser checks"
  echo "ALL OTHER CHECKS PASSED"
fi
