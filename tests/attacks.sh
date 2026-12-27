#!/usr/bin/env bash
# Attacks a throwaway local copy: a stranger with an account calls every function, the same request arrives many
# times at once, and (when Playwright is installed) scripts are hidden in every text people can type.
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/lib/testdb.sh
make_test_db fs_attack
Q="$PSQL -d $DB -v ON_ERROR_STOP=1"
CLOCK="set test.now = '2026-10-13 15:00 America/Chicago'"
$Q -f tests/attacks_test.sql 2>&1 | grep -E 'ok -|FAILED|ERROR|LINE' | sed 's/^psql:[^ ]* //'

# The same person taps "Sign up" 20 times at once.
U=00000000-0000-0000-0000-000000000002
pids=(); for _ in $(seq 20); do $Q -c "$CLOCK" -c "select claim_spot('$U', 1)" >/dev/null & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done
[ "$($Q -tAc 'select count(*) from registrations')" = 1 ] || { echo "FAILED: one person got more than one spot"; exit 1; }
echo "ok - 20 taps at once give one spot"

# Two payments for that spot, each reported 10 times, all at once.
R=$($Q -tAc 'select id from registrations')
pids=(); for _ in $(seq 10); do for x in a b; do
  $Q -c "$CLOCK" -c "select payment_completed('cs_$x', $R, 'pi_$x', 805, false)" >/dev/null & pids+=($!); done; done
for p in "${pids[@]}"; do wait "$p"; done
[ "$($Q -tAc "select (select count(*) from registrations where status = 'confirmed' and pay_state = 'authorized')
  || ' ' || (select count(*) from stripe_tasks t join registrations r on t.payment_intent_id <> r.payment_intent_id)
  || ' ' || (select count(*) from stripe_tasks) || ' ' || (select count(*) from payment_events)")" = "1 1 1 2" ] \
  || { echo "FAILED: two payments at once were not settled as one kept and one returned"; exit 1; }
echo "ok - two payments reported 20 times at once: one kept, one returned"

if node -e "require('playwright')" 2>/dev/null; then node tests/attacks_browser.mjs "$DB" "${ATTACK_PORT:-$(free_port)}"
else echo "Playwright is not installed: SKIPPED the typed-text attacks"; fi
echo "ALL ATTACKS FAILED, AS THEY SHOULD"
