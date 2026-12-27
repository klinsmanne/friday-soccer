# Shared by the test scripts: makes a throwaway local database with the app's schema and a test clock.
# Usage: source tests/lib/testdb.sh; make_test_db <name>   (sets DB; the database is dropped on exit)
export PGHOST="${PGHOST:-/tmp/pg}"
PSQL="psql -h $PGHOST -U postgres -X -q"
make_test_db() {
  DB="$1_$$"
  local schema; schema="$(mktemp)"
  $PSQL -c "create database $DB"
  trap '$PSQL -c "drop database if exists $DB with (force)" >/dev/null' EXIT
  sed -E 's/\bnow\(\)/public.clock()/g' supabase/schema.sql > "$schema"
  if ! $PSQL -d "$DB" -v ON_ERROR_STOP=1 -f tests/supabase_stub.sql -f "$schema" >/dev/null 2>"$schema.log"; then
    grep -E 'ERROR|LINE' "$schema.log"; echo "FAILED: schema.sql did not load"; exit 1
  fi
  rm -f "$schema" "$schema.log"
}
