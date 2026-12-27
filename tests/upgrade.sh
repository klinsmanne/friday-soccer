#!/usr/bin/env bash
# Runs this schema.sql twice over a database made by the version on main, with rows in it, and checks that nothing was lost.
# This is what happens to the live database at every update. A column or table that disappears, or a row that goes, fails it.
# If a change removes or rewrites something on purpose, say so in ALLOW below with the reason, in the same pull request.
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
ALLOW=""      # for example "outbox.old_column" (space separated)

# On GitHub only this change is downloaded, so fetch main's version too.
if ! git rev-parse -q --verify origin/main >/dev/null; then git fetch -q --depth 1 origin main:refs/remotes/origin/main; fi
dir="$(mktemp -d)"
for v in old new; do
  if [ $v = old ]; then git show origin/main:supabase/schema.sql; else cat supabase/schema.sql; fi | sed -E 's/\bnow\(\)/public.clock()/g' > "$dir/$v.sql"
done
make_test_db fs_up                  # makes the roles every version needs
OLD="${DB}_old"; $PSQL -c "create database $OLD"
trap '$PSQL -c "drop database if exists $OLD with (force)" -c "drop database if exists $DB with (force)" >/dev/null; rm -rf "$dir"' EXIT
Q="$PSQL -d $OLD -v ON_ERROR_STOP=1"
$Q -f tests/supabase_stub.sql -f "$dir/old.sql" >/dev/null 2>&1

# Every table on main needs an example row, or losing it would go unnoticed.
$Q -f tests/upgrade_rows.sql >/dev/null
empty=$($Q -tAc "select string_agg(relname, ' ') from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
  and query_to_xml(format('select 1 from public.%I limit 1', relname), false, true, '')::text = ''")
[ -z "$empty" ] || { echo "FAILED: no example row in: $empty. Add one to tests/upgrade_rows.sql"; exit 1; }

# One line for every value in every table.
snapshot() {
  $Q -tA -c "$($Q -tA -c "select string_agg(format('select %L || k.key || '' = '' || coalesce(k.value, ''null'') from public.%I t, jsonb_each_text(to_jsonb(t)) k',
    relname || '.', relname), ' union all ') from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'")" | sort
}
snapshot > "$dir/before"
for time in first second; do
  $Q -f "$dir/new.sql" >/dev/null 2>"$dir/log" || { grep -E 'ERROR|LINE' "$dir/log"; echo "FAILED: schema.sql stopped the $time time it ran on a database with data"; exit 1; }
  snapshot > "$dir/after"
  lost=$(comm -23 "$dir/before" "$dir/after")
  for a in $ALLOW; do lost=$(grep -v "^$a = " <<<"$lost" || true); done
  if [ -n "$lost" ]; then echo "FAILED: running schema.sql a $time time lost or changed:"; cut -c1-150 <<<"$lost" | head -20; exit 1; fi
done
echo "ok - schema.sql ran twice over a database with data ($(wc -l < "$dir/before") values in $(cut -d. -f1 "$dir/before" | sort -u | wc -l) tables), and nothing was lost"
