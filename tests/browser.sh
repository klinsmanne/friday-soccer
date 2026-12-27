#!/usr/bin/env bash
# Uses the app in a real browser, as a player and as the organizer (needs Playwright and Chromium).
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
make_test_db fs_web
node tests/browser_test.mjs "$DB" "${PORT:-$(free_port)}"
