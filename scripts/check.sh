#!/usr/bin/env bash
# Every check in one command. Exits non-zero if anything fails.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/local-db.sh
bash tests/run.sh
node --import ./tests/cf-stub.mjs tests/server_test.mjs
echo "ALL CHECKS PASSED"
