#!/usr/bin/env bash
# Measures the speed targets in docs/product-principles.md on a slowed-down phone (needs Playwright and Chromium).
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
make_test_db fs_speed
node tests/speed_test.mjs "$DB" "${PORT:-$(free_port)}"
