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
  # Roles belong to the whole server, so test runs side by side take turns making them.
  $PSQL -d postgres -c "begin; select pg_advisory_xact_lock(7301)" -c "$(sed -n '/^do \$\$ begin/,/^end \$\$;/p' tests/supabase_stub.sql)" -c "commit" >/dev/null
  if ! $PSQL -d "$DB" -v ON_ERROR_STOP=1 -f tests/supabase_stub.sql -f "$schema" >/dev/null 2>"$schema.log"; then
    grep -E 'ERROR|LINE' "$schema.log"; echo "FAILED: schema.sql did not load"; exit 1
  fi
  rm -f "$schema" "$schema.log"
}
# A port nothing else is using, so checks in two folders at once don't talk to each other's server.
free_port() { node -e "const s = require('net').createServer().listen(0, () => { console.log(s.address().port); s.close(); })"; }
