#!/usr/bin/env bash
# 40 members tap "Sign up" at the same moment for 18 spots, from 40 separate connections.
set -euo pipefail
DB=$1
PSQL="psql -h ${PGHOST:-/tmp/pg} -U postgres -X -q -d $DB"
$PSQL <<'SQL' >/dev/null
delete from stripe_tasks; delete from outbox; delete from payment_events; delete from registrations; delete from games;
select make_game('friday', '2026-10-16');
insert into auth.users (id, email, raw_user_meta_data) select gen_random_uuid(), 'race' || i || '@example.com', auth.test_invited() from generate_series(1, 40) i;
update profiles set full_name = 'Racer', waiver_accepted_at = now(), waiver_version = 2, blocked = false where email like 'race%';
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

# The same two moments, forced: the first person's sign-up (or the organizer's cancellation) is still being saved when the next
# sign-up arrives. The next one has to wait for it, not decide from the old list.
$PSQL -c "delete from registrations" -c "update games set max_players = 1" >/dev/null
read -r ONE TWO < <($PSQL -t -A -F ' ' -c "select min(id::text), max(id::text) from auth.users where email like 'race%'")
T="set test.now = '2026-10-12 14:00:01 America/Chicago'"
$PSQL -c "$T" -c "begin" -c "select claim_spot('$ONE', $GAME)" -c "select pg_sleep(1)" -c "commit" >/dev/null &
first=$!
sleep 0.4
OUT=$($PSQL -t -A -c "$T" -c "select claim_spot('$TWO', $GAME)->>'action'" 2>&1 || true)
wait $first
if [ "$OUT" = "waitlisted" ]; then echo "ok - two sign-ups for the last spot at the same moment: one spot, one on the waitlist"; else echo "FAILED race: the second sign-up for one spot got: $OUT"; exit 1; fi
$PSQL -c "delete from registrations" -c "begin" -c "update games set cancelled_at = clock() where id = $GAME" -c "select pg_sleep(1)" -c "commit" >/dev/null &
first=$!
sleep 0.4
OUT=$($PSQL -t -A -c "$T" -c "select claim_spot('$ONE', $GAME)->>'error'" 2>&1 || true)
wait $first
if [ "$OUT" = "This game was cancelled." ]; then echo "ok - nobody can pay for a game that is being cancelled"; else echo "FAILED race: signing up during a cancellation got: $OUT"; exit 1; fi
$PSQL -c "update games set cancelled_at = null, max_players = 18" -c "$T" -c "select claim_spot('$ONE', $GAME)" >/dev/null

# Two people using the same invitation at the same moment, 20 times over: only one ever gets in.
$PSQL -c "delete from invites" -c "insert into invites (phone, category_ids, token, expires_at) select '+1312556' || lpad(i::text, 4, '0'), '{friday}', 'race-' || i, clock() + interval '1 day' from generate_series(1, 20) i" \
  -c "delete from memberships" >/dev/null
pids3=()
i=0
for u in $($PSQL -t -A -c "select id from auth.users where email like 'race%' order by id"); do
  n=$((i / 2 + 1)); i=$((i + 1))
  $PSQL -c "set request.jwt.claim.sub = '$u'" -c "select redeem_invite('312556$(printf %04d $n)', 'Racer', true, 'race-$n', 2)" >/dev/null &
  pids3+=($!)
done
for p in "${pids3[@]}"; do wait $p; done
IN=$($PSQL -t -A -c "select count(*) || ' ' || count(distinct user_id) from memberships")
if [ "$IN" = "20 20" ]; then echo "ok - 20 invitations, each used by two people at once: 20 people got in"; else echo "FAILED race: $IN got in with 20 invitations"; exit 1; fi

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

# A payment that lands while the organizer is deleting that person: the organizer still gets to decide about the refund.
$PSQL -c "update registrations set status = 'removed' where status in ('confirmed','offered','waitlisted')" >/dev/null
WHO=$($PSQL -t -A -c "select user_id from registrations where id = $REG")
$PSQL -c "update profiles set is_admin = true, blocked = false where id = (select min(id::text)::uuid from profiles where id <> '$WHO')" >/dev/null
BOSS=$($PSQL -t -A -c "select id from profiles where is_admin and id <> '$WHO' order by id limit 1")
T="set test.now = '2026-10-12 14:05 America/Chicago'"
$PSQL -c "$T" -c "begin" -c "select payment_completed(null, $REG, 'pi_late', 805, true)" -c "select pg_sleep(1)" -c "commit" >/dev/null &
pay=$!
sleep 0.4
OUT=$($PSQL -c "$T" -c "set request.jwt.claim.sub = '$BOSS'" -c "select admin_delete_person('$WHO')" 2>&1 || true)
wait $pay
if [[ "$OUT" == *"just paid for a spot"* ]]; then echo "ok - someone who pays during their deletion is not deleted"; else echo "FAILED race: $OUT"; exit 1; fi

# The every-minute job never waits for, or gets stuck with, an organizer who is changing the same person.
$PSQL -c "update profiles set delete_requested_at = clock() where id = '$WHO'" >/dev/null
$PSQL -c "begin" -c "select 1 from profiles where id = '$WHO' for update" -c "select pg_sleep(2)" -c "commit" >/dev/null &
hold=$!
sleep 0.4
if $PSQL -c "set statement_timeout = '1s'" -c "select finish_deletions()" >/dev/null 2>&1; then echo "ok - the every-minute job skips someone an organizer is changing"; else echo "FAILED race: finish_deletions waited"; exit 1; fi
wait $hold
