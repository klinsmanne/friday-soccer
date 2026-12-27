#!/usr/bin/env bash
# 40 members tap "Sign up" at the same moment for 18 spots, from 40 separate connections.
set -euo pipefail
DB=$1
PSQL="psql -h ${PGHOST:-/tmp/pg} -U postgres -X -q -d $DB"
$PSQL <<'SQL' >/dev/null
delete from stripe_tasks; delete from outbox; delete from payment_events; delete from registrations; delete from games;
select make_game('friday', '2026-10-16');
insert into auth.users (id, email) select gen_random_uuid(), 'race' || i || '@example.com' from generate_series(1, 40) i;
update profiles set full_name = 'Racer', waiver_accepted_at = now(), blocked = false where email like 'race%';
insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles where email like 'race%';
SQL
GAME=$($PSQL -t -A -c "select id from games limit 1")
pids=()
for u in $($PSQL -t -A -c "select id from auth.users where email like 'race%'"); do
  $PSQL -c "set test.now = '2026-10-12 14:00:01 America/Chicago'" -c "select claim_spot('$u', $GAME)" >/dev/null &
  pids+=($!)
done
for p in "${pids[@]}"; do wait $p; done
RESULT=$($PSQL -t -A -c "select count(*) filter (where status='holding') || ' got spots, ' || count(*) filter (where status='waitlisted') || ' waitlisted' from registrations")
if [ "$RESULT" = "18 got spots, 22 waitlisted" ]; then echo "ok - 40 simultaneous taps: exactly $RESULT"; else echo "FAILED race: $RESULT"; exit 1; fi

# Two devices opening a new payment page for the same spot, over and over: no errors, and only the newest page stays open.
NOW="set test.now = '2026-10-12 14:00:01 America/Chicago';"
REG=$($PSQL -t -A -c "select id from registrations where status = 'holding' limit 1")
$PSQL -c "$NOW" -c "select attach_checkout($REG, 'cs_first', 'u')" >/dev/null
for d in a b c d; do
  (echo "$NOW"; for i in $(seq 1 25); do echo "select attach_checkout($REG, 'cs_${d}_$i', 'u');"; done) | $PSQL -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
  pids2+=($!)
done
for p in "${pids2[@]}"; do wait $p || { echo "FAILED race: payment pages got in each other's way"; exit 1; }; done
LEFT=$($PSQL -t -A -c "select count(*) from stripe_tasks where kind = 'expire_session' and registration_id = $REG")
if [ "$LEFT" = "100" ]; then echo "ok - 4 devices, 101 payment pages: every replaced page is closed"; else echo "FAILED race: $LEFT of 100 replaced pages closed"; exit 1; fi
