#!/usr/bin/env bash
# Runs the security checks: database rules (throwaway local Postgres) and server.
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
make_test_db fs_sec
$PSQL -d $DB -f tests/security_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|PASSED|LINE' | sed 's/^psql:[^ ]* //'
node --import ./tests/cf-stub.mjs tests/security_test.mjs
