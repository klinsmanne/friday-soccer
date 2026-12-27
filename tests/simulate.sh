#!/usr/bin/env bash
# Whole game weeks with a pretend Stripe that misbehaves (see simulate.mjs). Usage: tests/simulate.sh [weeks] [first seed]
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
make_test_db fs_sim
node --import ./tests/cf-stub.mjs tests/simulate.mjs "$DB" "${1:-12}" "${2:-1}"
