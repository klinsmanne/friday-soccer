#!/usr/bin/env bash
# Runs the security checks: database rules (throwaway local Postgres) and server.
set -euo pipefail
cd "$(dirname "$0")/.."
PSQL="psql -h ${PGHOST:-/tmp/pg} -U postgres -X -q"
DB=fs_sec_$$
$PSQL -c "create database $DB"
trap '$PSQL -c "drop database $DB" >/dev/null; rm -f /tmp/schema_sec_$$.sql' EXIT
sed -E 's/\bnow\(\)/public.clock()/g' supabase/schema.sql > /tmp/schema_sec_$$.sql
$PSQL -d $DB -v ON_ERROR_STOP=1 -f tests/supabase_stub.sql -f /tmp/schema_sec_$$.sql >/dev/null 2>&1
$PSQL -d $DB -f tests/security_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|PASSED|LINE' | sed 's/^psql:[^ ]* //'
node --import ./tests/cf-stub.mjs tests/security_test.mjs
