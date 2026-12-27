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
make_test_db fs_up                  # this version, new and empty
OLD="${DB}_old"; $PSQL -c "create database $OLD"
trap '$PSQL -c "drop database if exists $OLD with (force)" -c "drop database if exists $DB with (force)" >/dev/null; rm -rf "$dir"' EXIT

# The example rows have to cover this version, or losing something would go unnoticed.
$PSQL -d "$DB" -v ON_ERROR_STOP=1 -f tests/upgrade_rows.sql >/dev/null
bare=$($PSQL -d "$DB" -tA -c "$($PSQL -d "$DB" -tA -c "select string_agg(format('select %L where not exists (select 1 from public.%I where %I is not null)',
  table_name || '.' || column_name, table_name, column_name), ' union all ') from information_schema.columns where table_schema = 'public'
  and table_name in (select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r')")")
[ -z "$bare" ] || { echo "FAILED: add an example value to tests/upgrade_rows.sql for:" $bare; exit 1; }

Q="$PSQL -d $OLD -v ON_ERROR_STOP=1"
$Q -f tests/supabase_stub.sql -f "$dir/old.sql" >/dev/null 2>&1
$Q -f tests/upgrade_rows.sql >/dev/null

# One line for every value in every table: table[row].column = value
snapshot() {
  $Q -tA -c "$($Q -tA -c "select string_agg(format('select %L || (select string_agg(to_jsonb(t)->>c, '','') from unnest(%L::text[]) c) || ''].'' || k.key || '' = '' || coalesce(k.value, ''null'') from public.%I t, jsonb_each_text(to_jsonb(t)) k',
    c.relname || '[', (select array_agg(a.attname::text) from pg_index x join pg_attribute a on a.attrelid = x.indrelid and a.attnum = any(x.indkey) where x.indrelid = c.oid and x.indisprimary),
    c.relname), ' union all ') from pg_class c where relnamespace = 'public'::regnamespace and relkind = 'r'")" | sort
}
snapshot > "$dir/before"
for time in first second; do
  $Q -f "$dir/new.sql" >/dev/null 2>"$dir/log" || { grep -E 'ERROR|LINE' "$dir/log"; echo "FAILED: schema.sql stopped the $time time it ran on a database with data"; exit 1; }
  snapshot > "$dir/after"
  lost=$(comm -23 "$dir/before" "$dir/after")
  for a in $ALLOW; do lost=$(grep -vE "^${a%%.*}\[.*\]\.${a#*.} = " <<<"$lost" || true); done
  if [ -n "$lost" ]; then echo "FAILED: running schema.sql a $time time lost or changed:"; cut -c1-150 <<<"$lost" | head -20; exit 1; fi
done
echo "ok - schema.sql ran twice over a database with data ($(wc -l < "$dir/before") values in $(cut -d[ -f1 "$dir/before" | sort -u | wc -l) tables), and nothing was lost"
