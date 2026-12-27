-- Situations that went wrong once, or easily could. Run with tests/run.sh, on an empty throwaway database.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
create function pg_temp.at(ts text) returns void language sql as $$ select set_config('test.now', ts || ' America/Chicago', false) $$;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as
  $$ begin if not coalesce(ok,false) then raise exception 'FAILED: %', what; end if; raise notice 'ok - %', what; end $$;
create function pg_temp.u(i int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid $$;
create function pg_temp.as_user(i int) returns void language sql as $$ select set_config('request.jwt.claim.sub', pg_temp.u(i)::text, false) $$;
create function pg_temp.reg(i int) returns registrations language sql as
  $$ select * from registrations where user_id = pg_temp.u(i) order by id desc limit 1 $$;
create function pg_temp.refused(q text, what text) returns void language plpgsql as
  $$ begin begin execute q; exception when others then raise notice 'ok - % (%)', what, sqlerrm; return; end; raise exception 'FAILED: %', what; end $$;
-- Signs a player up and pays. p_captured: was the card charged right away, or only put on hold?
create function pg_temp.pay(i int, g bigint, p_captured boolean default false) returns text language plpgsql as $$
declare c jsonb := claim_spot(pg_temp.u(i), g); k text := i || '_' || g || '_' || (c->>'registration_id');
begin
  if c->>'action' <> 'pay' then return c->>'action'; end if;
  perform attach_checkout((c->>'registration_id')::bigint, 'cs_' || k, 'u');
  return payment_completed('cs_' || k, null, 'pi_' || k, 805, p_captured)->>'result';
end $$;
create function pg_temp.done(p_kind text, p_result text) returns void language sql as
  $$ select task_done(id, true, p_result, 805, 'ref_' || id, null) from stripe_tasks where kind = p_kind and status = 'pending' order by id $$;
set client_min_messages = notice;

select pg_temp.at('2026-10-12 14:05');
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(i), case when i = 1 then 'organizer@example.com' else 'p' || i || '@example.com' end, auth.test_invited() from generate_series(1, 12) i;
update profiles set full_name = 'Player ' || right(id::text, 2), waiver_accepted_at = now(), waiver_version = 2, is_admin = (email = 'organizer@example.com');
insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles where not is_admin;
update categories set max_players = 4 where id = 'friday';
create temp table t as select (make_game('friday', d::date)).id as id, d::date as d from generate_series('2026-10-16'::date, '2026-11-13', '7 days') d;
create function pg_temp.g(p date) returns bigint language sql as $$ select id from t where d = p $$;

-- 1. Paying around the Thursday 8 PM deadline
select pg_temp.at('2026-10-15 19:50');
select claim_spot(pg_temp.u(2), pg_temp.g('2026-10-16'));
select attach_checkout((pg_temp.reg(2)).id, 'cs_late', 'u');
select pg_temp.pay(3, pg_temp.g('2026-10-16'));
select pg_temp.at('2026-10-15 20:00'); select tick_db();
select pg_temp.check((select count(*) = 1 from stripe_tasks where kind = 'capture'), 'the held card is charged at the deadline');
select payment_completed('cs_late', null, 'pi_late', 805, false);
select pg_temp.check((select count(*) = 1 from stripe_tasks where kind = 'capture' and registration_id = (pg_temp.reg(2)).id),
  'a payment page opened before the deadline and paid after it is charged right away');
select pg_temp.check((select body like '%is being charged%' from outbox where kind = 'payment_confirmed' and user_id = pg_temp.u(2)), '…and the message says so');
select pg_temp.done('capture', 'captured');
select pg_temp.check((select count(*) = 2 from registrations where pay_state = 'captured'), 'both cards charged once');

-- 2. A charge that finishes late must not undo a refund
select pg_temp.as_user(3); select drop_out(pg_temp.g('2026-10-16'));
select pg_temp.pay(4, pg_temp.g('2026-10-16'), true);
select pg_temp.done('release_or_refund', 'refunded');
select enqueue_task((pg_temp.reg(3)).id, 'capture', 'slow retry'); select pg_temp.done('capture', 'captured');
select pg_temp.check((pg_temp.reg(3)).pay_state = 'refunded', 'a slow retry doesn''t undo a refund');

-- 3. Blocking someone, or removing them from the group, frees what they haven't paid for
select pg_temp.pay(i, pg_temp.g('2026-10-16'), true) from generate_series(5, 6) i;
select claim_spot(pg_temp.u(i), pg_temp.g('2026-10-16')) from generate_series(7, 9) i;
select pg_temp.as_user(1);
select admin_block(pg_temp.u(7), true);
select admin_set_membership(pg_temp.u(8), 'friday', 'removed');
select pg_temp.check((pg_temp.reg(7)).status = 'removed' and (pg_temp.reg(8)).status = 'removed', 'blocked and removed people leave the waitlist');
select pg_temp.as_user(5); select drop_out(pg_temp.g('2026-10-16'));
select pg_temp.check((pg_temp.reg(9)).status = 'offered', 'the spot is offered to the next person who can take it');
update profiles set blocked = true where id = pg_temp.u(9);
select admin_block(pg_temp.u(12), true) from (select pg_temp.as_user(1)) x;
select pg_temp.check((select count(*) = 1 from registrations where user_id = pg_temp.u(5)), 'a paid spot is untouched by the clean-up');
update profiles set blocked = false; update memberships set status = 'approved' where category_id = 'friday';

-- 4. Cancelling: everyone gets their money back, including late drops, and only before the game is over
select pg_temp.at('2026-10-16 20:05'); select tick_db();
select pg_temp.check((pg_temp.reg(5)).late_drop_refund = 'forfeited', 'a late drop nobody replaced is not refunded…');
select pg_temp.as_user(1); select admin_cancel_game(pg_temp.g('2026-10-16'), 'storm');
select pg_temp.check((pg_temp.reg(5)).pay_state = 'refund_pending', '…unless the game is then cancelled');
select pg_temp.check((select count(*) = 0 from registrations where game_id = pg_temp.g('2026-10-16') and pay_state in ('authorized','captured')), 'cancelling returns every payment');
select pg_temp.at('2026-10-18 12:00');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(tick_db()) x where (x->>'game')::bigint = pg_temp.g('2026-10-16')), 'a cancelled game needs no more work');

-- 5. Changing a game
select pg_temp.at('2026-10-19 14:05');
select pg_temp.pay(i, pg_temp.g('2026-10-23')) from generate_series(2, 3) i;
select admin_update_game(pg_temp.g('2026-10-23'), null, 5, null);
select pg_temp.check((select count(*) = 0 from outbox where kind = 'game_changed'), 'changing only the player limit messages nobody');
select admin_update_game(pg_temp.g('2026-10-23'), 'North Field', null, '21:00');
select pg_temp.check((select count(*) = 2 and bool_and(body like '%9:00 PM, North Field%It was 10:00 PM%') from outbox where kind = 'game_changed'),
  'players are told the new time and place');
select pg_temp.refused($$select admin_update_game(pg_temp.g('2026-10-30'), null, 0, null)$$, 'a player limit of 0 is refused');
select pg_temp.refused($$select admin_add_games('friday', '2026-10-09', '2026-10-09', null)$$, 'a game in the past is refused');

-- 6. The organizer's arrows reorder the list they are shown in
select admin_add(pg_temp.g('2026-10-23'), pg_temp.u(4));
select pg_temp.pay(i, pg_temp.g('2026-10-23')) from generate_series(5, 6) i;
select claim_spot(pg_temp.u(7), pg_temp.g('2026-10-23'));
update registrations set sort_at = '2026-10-19 14:00 America/Chicago'::timestamptz + id * interval '1 second' where game_id = pg_temp.g('2026-10-23');
select admin_move((pg_temp.reg(4)).id, 'up');
select pg_temp.check((pg_temp.reg(4)).sort_at < (pg_temp.reg(3)).sort_at, 'a saved spot moves among the players');
select admin_move((pg_temp.reg(7)).id, 'up');
select pg_temp.check((pg_temp.reg(7)).sort_at > (pg_temp.reg(6)).sort_at, 'someone waiting can''t be moved into the players');

-- 7. A card hold that ran out before it was charged
select pg_temp.at('2026-10-22 20:00'); select tick_db();
select task_done((select id from stripe_tasks where kind = 'capture' and status = 'pending' and registration_id = (pg_temp.reg(2)).id), true, 'nothing', null, null, null);
select pg_temp.check((pg_temp.reg(2)).status = 'offered' and (pg_temp.reg(2)).pay_state = 'none' and (pg_temp.reg(2)).offer_expires_at = '2026-10-22 22:00 America/Chicago'
  and exists (select 1 from outbox where kind = 'pay_again' and user_id = pg_temp.u(2)), 'a player whose card hold ran out keeps the spot and is asked to pay again');
select pg_temp.check(exists (select 1 from outbox where kind = 'admin_alert' and body like 'The card hold for Player 02%'),
  'the organizer is told when a card couldn''t be charged');

-- 7b. Moving a game later after sign-ups closed
begin;
select pg_temp.at('2026-10-23 19:05'); select tick_db();
select pg_temp.check((select closed_processed from games where id = pg_temp.g('2026-10-23')), 'sign-ups closed two hours before the new time');
select pg_temp.as_user(1); select admin_update_game(pg_temp.g('2026-10-23'), null, null, '23:00');
select pg_temp.check((select not closed_processed from games where id = pg_temp.g('2026-10-23')), 'moving the game later opens sign-ups again, to be closed again');
rollback;

-- 8. After the game
select pg_temp.at('2026-10-24 09:00'); select tick_db();
select pg_temp.as_user(3);
select pg_temp.check(drop_out(pg_temp.g('2026-10-23'))->>'message' = 'This game is already over.' and (pg_temp.reg(3)).status = 'confirmed', 'nobody can drop out of a finished game');
select pg_temp.as_user(1);
select pg_temp.check((select motm_state = 'open' from games where id = pg_temp.g('2026-10-23')), 'voting is open');
begin;
select admin_cancel_game(pg_temp.g('2026-10-23'), 'washed out');
select pg_temp.check((select motm_state = 'skipped' from games where id = pg_temp.g('2026-10-23'))
  and not exists (select 1 from registrations where game_id = pg_temp.g('2026-10-23') and pay_state in ('authorized','captured')),
  'a washed-out game can still be cancelled the next morning, with refunds and no voting');
rollback;
select pg_temp.at('2026-10-26 14:05');
select pg_temp.refused($$select admin_cancel_game(pg_temp.g('2026-10-23'), 'x')$$, 'a game that ended days ago can''t be cancelled by mistake'); select pg_temp.pay(3, pg_temp.g('2026-10-30'));
select pg_temp.check((select (p->>'games_played')::int = 1 from jsonb_array_elements(admin_members()->'people') p where (p->>'id')::uuid = pg_temp.u(3)),
  'games played counts finished games only');

-- 9. One broken game doesn't stop the rest, and the status report notices
update settings set reminder_time = '09:00';
create function pg_temp.fail() returns trigger language plpgsql as $$ begin if new.id = pg_temp.g('2026-10-30') then raise exception 'boom'; end if; return new; end $$;
update games set opens_at = '2026-10-26 14:00 America/Chicago' where id = pg_temp.g('2026-11-06');
create trigger t_fail before update on games for each row execute function pg_temp.fail();
select tick_db();
select pg_temp.check((select opened_notified from games where id = pg_temp.g('2026-11-06')), 'one broken game doesn''t hold up the others');
select pg_temp.check((health_report()->>'last_run_ok') = 'false', 'the status report shows the problem');
drop trigger t_fail on games; select tick_db();
select pg_temp.check((health_report()->>'last_run_ok') = 'true' and (health_report()->>'last_run_seconds')::int = 0, '…and clears once it''s fixed');
select pg_temp.at('2026-10-26 14:30');
select pg_temp.check((health_report()->>'last_run_seconds')::int = 1500, 'the status report shows when the job stopped running');

-- 10. A replaced payment page is closed
select claim_spot(pg_temp.u(9), pg_temp.g('2026-10-30'));
select attach_checkout((pg_temp.reg(9)).id, 'cs_a', 'u'); select attach_checkout((pg_temp.reg(9)).id, 'cs_b', 'u');
select pg_temp.check((select count(*) = 1 from stripe_tasks where kind = 'expire_session' and session_id = 'cs_a'), 'a replaced payment page is closed');

-- 11. Paid, but Stripe's message never came
create function pg_temp.n() returns bigint language sql as $$ select pg_temp.g('2026-11-13') $$;
select pg_temp.at('2026-11-09 14:00'); select webhook_seen(); select pg_temp.at('2026-11-09 14:05'); select tick_db();
select claim_spot(pg_temp.u(i), pg_temp.n()) from generate_series(2, 5) i;
select attach_checkout((pg_temp.reg(i)).id, 'cs_x' || i, 'u') from generate_series(2, 4) i;
select claim_spot(pg_temp.u(6), pg_temp.n());
select pg_temp.check(expiring_sessions() = '[]', 'nothing to ask while the holds are running');
select pg_temp.at('2026-11-09 14:17');
select pg_temp.check(expiring_sessions() = '["cs_x2", "cs_x3", "cs_x4"]', 'Stripe is asked about every hold that ran out with a payment page');
insert into stripe_tasks (registration_id, kind, session_id) values ((pg_temp.reg(3)).id, 'expire_session', 'cs_old3');
select session_closed('cs_x3'); select tick_db();
select pg_temp.check((pg_temp.reg(3)).status = 'holding', 'a replaced page that isn''t closed yet is checked first');
select pg_temp.done('expire_session', 'expired'); select session_closed('cs_x3'); select tick_db();
select pg_temp.check((pg_temp.reg(2)).status = 'holding' and (pg_temp.reg(3)).status = 'expired' and (pg_temp.reg(5)).status = 'expired', 'only spots known to be unpaid are released');
select pg_temp.check(payment_completed('cs_x2', null, 'pi_x2', 805, false)->>'result' = 'confirmed', 'a payment found by asking keeps the spot');
select pg_temp.at('2026-11-09 14:50'); select tick_db();
select pg_temp.check((pg_temp.reg(4)).status = 'holding', 'the spot is kept while Stripe can''t be reached…');
select pg_temp.at('2026-11-09 15:02'); select tick_db();
select pg_temp.check((pg_temp.reg(4)).status = 'expired', '…but not for more than 45 minutes');
select pg_temp.check(health_report()->>'webhook_ok' = 'false', 'the status report shows that Stripe''s messages aren''t arriving');
select webhook_seen(); select pg_temp.check(health_report()->>'webhook_ok' = 'true', '…and clears when one does');

-- 11b. Nothing is released before Stripe was asked, and asking can't keep a spot for long
begin;
insert into registrations (game_id, user_id, status, hold_expires_at) select pg_temp.n(), pg_temp.u(i), 'holding', public.clock() + interval '1 minute' from generate_series(7, 8) i;
select attach_checkout((pg_temp.reg(i)).id, 'cs_y' || i, 'u') from generate_series(7, 8) i;
select pg_temp.at('2026-11-09 15:04'); select tick_db(true);
select pg_temp.check((select count(*) = 2 from registrations where id in ((pg_temp.reg(7)).id, (pg_temp.reg(8)).id) and status = 'holding'), 'a hold that ran out is not released before Stripe was asked');
select pg_temp.check(not attach_checkout((pg_temp.reg(7)).id, 'cs_y7b', 'u'), 'no new payment page once the time ran out');
select expiring_sessions(); select checkout_expired('cs_y7'); select session_closed('cs_y8'); select tick_db(true);
select pg_temp.check((select count(*) = 0 from registrations where id in ((pg_temp.reg(7)).id, (pg_temp.reg(8)).id) and status = 'holding'), 'both are released as soon as Stripe says the pages are closed');
insert into registrations (game_id, user_id, status, offer_started_at, offer_expires_at) values (pg_temp.n(), pg_temp.u(9), 'offered', public.clock(), public.clock() + interval '1 minute');
select attach_checkout((pg_temp.reg(9)).id, 'cs_z', 'u');
select pg_temp.at('2026-11-09 15:06'); select expiring_sessions(); select checkout_expired('cs_z'); select tick_db(true);
select pg_temp.check((pg_temp.reg(9)).status = 'expired', 'an offer goes to the next person even if Stripe''s message comes first');
select payment_completed('cs_nobody', null, 'pi_nobody', 805, true); select payment_completed('cs_nobody', null, 'pi_nobody', 805, true);
select pg_temp.check((select count(*) = 1 from outbox where body like '%pi_nobody%'), 'a payment nobody can place is reported once');
rollback;

-- 11c. Paid on an older page while a newer one is open
begin;
insert into registrations (game_id, user_id, status, hold_expires_at) values (pg_temp.n(), pg_temp.u(7), 'holding', public.clock() + interval '10 minutes');
select attach_checkout((pg_temp.reg(7)).id, 'cs_o1', 'u'); select attach_checkout((pg_temp.reg(7)).id, 'cs_o2', 'u');
select payment_completed('cs_o1', (pg_temp.reg(7)).id, 'pi_o1', 805, false);
select pg_temp.check((pg_temp.reg(7)).status = 'confirmed' and exists (select 1 from stripe_tasks where kind = 'expire_session' and session_id = 'cs_o2'), 'paying on one page closes the other');
rollback;

-- 12. A late drop is refunded when someone fills the spot, even after sign-ups close, and only then
begin;
select payment_completed(null, (pg_temp.reg(6)).id, 'pi_x6', 805, false);
select pg_temp.pay(i, pg_temp.n()) from generate_series(7, 7) i;
select pg_temp.at('2026-11-12 20:00'); select tick_db(); select pg_temp.done('capture', 'captured');
select claim_spot(pg_temp.u(8), pg_temp.n()); select attach_checkout((pg_temp.reg(8)).id, 'cs_x8', 'u');
select pg_temp.at('2026-11-12 20:02'); select pg_temp.as_user(2); select drop_out(pg_temp.n());
select payment_completed('cs_x8', null, 'pi_x8', 805, true);
select pg_temp.check((pg_temp.reg(2)).late_drop_refund = 'pending', 'someone who was already paying doesn''t count as filling the spot');
select pg_temp.at('2026-11-13 20:01'); select tick_db();
select pg_temp.check((pg_temp.reg(2)).late_drop_refund = 'forfeited', 'nobody took the spot before sign-ups closed');
-- a card that ran out: paying again for your own spot isn't filling someone else's
update registrations set pay_state = 'authorized' where id = (pg_temp.reg(7)).id;
select enqueue_task((pg_temp.reg(7)).id, 'capture', 'x'); select pg_temp.done('capture', 'nothing');
select payment_completed(null, (pg_temp.reg(7)).id, 'pi_x7b', 805, true);
select pg_temp.check((pg_temp.reg(7)).status = 'confirmed' and (pg_temp.reg(2)).pay_state = 'captured', 'paying again for your own spot doesn''t refund someone else');
select pg_temp.as_user(1); select admin_add(pg_temp.n(), pg_temp.u(9));
select payment_completed(null, (pg_temp.reg(9)).id, 'pi_x9', 805, true);
select pg_temp.check((pg_temp.reg(2)).pay_state = 'refund_pending', 'an organizer filling the spot after sign-ups close refunds the late drop');
rollback;

-- 12b. Two late drops, both spots filled, and the second one is paid first
begin;
update registrations set stripe_check_at = public.clock() - interval '2 days' where id = (pg_temp.reg(2)).id;
select payment_completed(null, (pg_temp.reg(6)).id, 'pi_x6', 805, false);
select pg_temp.pay(i, pg_temp.n()) from generate_series(7, 8) i;
select claim_spot(pg_temp.u(i), pg_temp.n()) from generate_series(9, 10) i;
select pg_temp.at('2026-11-12 20:00'); select tick_db(); select pg_temp.done('capture', 'captured');
select pg_temp.at('2026-11-12 20:10'); select pg_temp.as_user(6); select drop_out(pg_temp.n());
select pg_temp.at('2026-11-12 20:20'); select pg_temp.as_user(7); select drop_out(pg_temp.n());
select payment_completed(null, (pg_temp.reg(10)).id, 'pi_w2', 805, true); select payment_completed(null, (pg_temp.reg(9)).id, 'pi_w1', 805, true);
select pg_temp.check((select count(*) = 2 from registrations where id in ((pg_temp.reg(6)).id, (pg_temp.reg(7)).id) and pay_state = 'refund_pending'), 'two late drops are both refunded, whichever spot is paid first');
-- a second check with Stripe starts fresh for someone asked to pay again
update registrations set pay_state = 'authorized' where id = (pg_temp.reg(2)).id;
select enqueue_task((pg_temp.reg(2)).id, 'capture', 'x'); select pg_temp.done('capture', 'nothing');
select attach_checkout((pg_temp.reg(2)).id, 'cs_again', 'u');
select pg_temp.at('2026-11-13 19:59'); select pg_temp.check(expiring_sessions() ? 'cs_again', 'Stripe is asked again about someone who was asked to pay again');
rollback;

-- 13. Refunds: never given up on, and noticed when they come back
select pg_temp.as_user(2); select drop_out(pg_temp.n());
create temp table rt as select id from stripe_tasks where registration_id = (pg_temp.reg(2)).id and kind = 'release_or_refund';
do $$ begin for i in 1..12 loop perform task_done((select id from rt), false, null, null, null, 'balance too low'); end loop; end $$;
select pg_temp.check((select status = 'pending' and next_try_at = public.clock() + interval '1 hour' from stripe_tasks where id = (select id from rt)), 'a failing refund is tried every hour, for as long as it takes');
select pg_temp.check((health_report()->>'failed_payments')::int > 0, '…the status report shows it');
select pg_temp.check((select count(*) = 1 from outbox where kind = 'admin_alert' and body like 'A refund for Player 02%has failed 10 times%'), '…and the organizer is told');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(take_tasks(50)) x where (x->>'id')::bigint = (select id from rt)), '…not before its time');
select pg_temp.refused('delete from auth.users where id = pg_temp.u(2)', 'an account with a refund in progress can''t be deleted');
select pg_temp.as_user(1); select admin_retry_payments();
select pg_temp.check(exists (select 1 from jsonb_array_elements(take_tasks(50)) x where (x->>'id')::bigint = (select id from rt)), 'the organizer can retry at once');
select pg_temp.check(take_tasks(50) = '[]', 'work that was just handed out isn''t handed out twice');
select task_done((select id from rt), true, 'refunded', 805, 're_x2', null);
select refund_failed('re_x2', 'pi_x2', 'lost_or_stolen_card'); select refund_failed('re_x2', 'pi_x2', 'lost_or_stolen_card');
select pg_temp.check((pg_temp.reg(2)).pay_state = 'refund_failed' and (select count(*) = 1 from outbox where kind = 'admin_alert' and title = 'A refund came back'), 'a refund the bank sent back is noticed once');
select pg_temp.refused('delete from auth.users where id = pg_temp.u(2)', 'an account that is still owed money can''t be deleted');
select admin_settle_refund((pg_temp.reg(2)).id);
select pg_temp.done('release_or_refund', 'refunded');   -- an older refund of theirs
begin; delete from auth.users where id = pg_temp.u(2); select pg_temp.check(true, 'a settled account can be deleted'); rollback;
select pg_temp.as_user(5); select pg_temp.refused('select admin_retry_payments()', 'players can''t retry payments');
select pg_temp.refused('select admin_refund(1)', 'players can''t refund'); select pg_temp.refused('select admin_settle_refund(1)', 'players can''t settle refunds');

-- 13b. Work that is started over and over without finishing doesn't look healthy
begin;
update stripe_tasks set status = 'done'; select enqueue_task((pg_temp.reg(2)).id, 'release_or_refund', 'x');
do $$ begin for i in 1..20 loop perform pg_temp.at((timestamp '2026-11-09 16:00' + i * interval '3 minutes')::text); perform take_tasks(8); end loop; end $$;
select pg_temp.check((health_report()->>'waiting_payments')::int > 0 and (select count(*) = 1 from outbox where body like '%never finished%'), 'work that never finishes is reported');
rollback;

-- 13c. An extra payment whose refund comes back is still owed
begin;
select payment_completed(null, (pg_temp.reg(6)).id, 'pi_one', 805, true); select payment_completed(null, (pg_temp.reg(6)).id, 'pi_two', 805, true);
select pg_temp.refused($$select refund_failed('re_two', 'pi_two', 'x')$$, 'a returned refund we haven''t recorded yet is asked for again');
select task_done((select id from stripe_tasks where payment_intent_id = 'pi_two'), true, 'refunded', 805, 're_two', null);
select refund_failed('re_two', 'pi_two', 'x');
select pg_temp.check(refund_owed((pg_temp.reg(6)).id) = 805 and (pg_temp.reg(6)).pay_state = 'captured', 'the extra money is owed, and the spot stays paid');
select pg_temp.as_user(1); select admin_settle_refund((pg_temp.reg(6)).id);
select pg_temp.check(refund_owed((pg_temp.reg(6)).id) = 0, '…until the organizer pays it back');
select pg_temp.refused('delete from auth.users where id = pg_temp.u(6)', 'someone paid up for a coming game can''t be deleted');
select admin_remove((pg_temp.reg(6)).id, false); select admin_cancel_game(pg_temp.n(), 'rain');
select pg_temp.check((pg_temp.reg(6)).pay_state = 'refund_pending', 'cancelling a game also refunds someone removed without a refund');
rollback;

-- 14. Refunding someone who already left the list
select payment_completed(null, (pg_temp.reg(6)).id, 'pi_x6', 805, true);
select pg_temp.as_user(1); select pg_temp.refused('select admin_refund((pg_temp.reg(6)).id)', 'someone still playing is removed first');
select admin_remove((pg_temp.reg(6)).id, false); select admin_refund((pg_temp.reg(6)).id);
select pg_temp.check((pg_temp.reg(6)).pay_state = 'refund_pending', 'someone removed without a refund can be refunded later');
select pg_temp.refused('select admin_refund((pg_temp.reg(6)).id)', '…once');

-- 15. The organizer hears about undelivered email once a day
update outbox set status = 'sending', attempts = 10 where id in (select min(id) from outbox union select max(id) from outbox);
select outbox_result('{}', (select array_agg(id) from outbox where attempts = 10), '{}'); select outbox_result('{}', (select array_agg(id) from outbox where attempts = 10), '{}');
select pg_temp.check((select count(*) = 1 from outbox where kind = 'admin_mail_alert'), 'the organizer is told once that emails aren''t arriving');

update categories set max_players = 18 where id = 'friday';
select 'ALL SCENARIO TESTS PASSED' as result;
