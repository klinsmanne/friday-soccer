#!/usr/bin/env bash
# Local copy of the app with made-up data, fake sign-in and fake payments. Nothing here is live.
#   bash scripts/preview.sh [port]
# Sign in as organizer@example.com or player@example.com with code 123456.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${1:-8787}
DB=preview_$PORT
bash scripts/local-db.sh
export PGOPTIONS='-c client_min_messages=warning'
PSQL="psql -h /tmp/pg -U postgres -X -q -v ON_ERROR_STOP=1"
$PSQL -c "drop database if exists $DB with (force)" -c "create database $DB"
$PSQL -d $DB -f tests/supabase_stub.sql >/dev/null
sed -E 's/\bnow\(\)/public.clock()/g' supabase/schema.sql | $PSQL -d $DB >/dev/null
$PSQL -d $DB >/dev/null <<'SQL'
insert into auth.users (email, raw_user_meta_data) values ('organizer@example.com', null), ('player@example.com', auth.test_invited());
delete from invites;
update profiles set full_name = initcap(split_part(email, '@', 1)) || ' Example', waiver_accepted_at = now(), waiver_version = 2;
insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles;
-- A Friday game about a week away, with sign-ups already open.
select make_game('friday', (current_date + 7 + (12 - extract(dow from current_date)::int) % 7));
update games set opens_at = now() - interval '1 hour';
SQL
exec node tests/devserver.mjs $DB "$PORT"
