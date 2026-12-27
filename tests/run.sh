#!/usr/bin/env bash
# Runs the database rule tests against a throwaway local Postgres (needs Postgres 16 installed).
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
make_test_db fs_test
$PSQL -d $DB -f tests/rules_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|PASSED|LINE' | sed 's/^psql:[^ ]* //'
$PSQL -d $DB -c "truncate auth.users, games cascade" >/dev/null 2>&1
$PSQL -d $DB -f tests/scenarios_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|PASSED|LINE' | sed 's/^psql:[^ ]* //'
$PSQL -d $DB -c "truncate auth.users, games, invites cascade" >/dev/null 2>&1
$PSQL -d $DB -f tests/invites_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|PASSED|LINE' | sed 's/^psql:[^ ]* //'
$PSQL -d $DB -c "truncate auth.users, games, invites, waiver_acceptances cascade" >/dev/null 2>&1
$PSQL -d $DB -f tests/privacy_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|PASSED|LINE' | sed 's/^psql:[^ ]* //'
bash tests/race_test.sh $DB
