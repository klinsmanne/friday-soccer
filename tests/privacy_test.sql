-- The waiver record, deleting a person, and clearing old details. Run by tests/run.sh on a throwaway local database.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as
  $$ begin if not coalesce(ok,false) then raise exception 'FAILED: %', what; end if; raise notice 'ok - %', what; end $$;
create function pg_temp.u(i int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid $$;
create function pg_temp.as_user(i int) returns void language sql as $$ select set_config('request.jwt.claim.sub', pg_temp.u(i)::text, false) $$;
create function pg_temp.at(t text) returns void language sql as $$ select set_config('test.now', t || ' America/Chicago', false) $$;
create function pg_temp.refused(q text, pat text, what text) returns void language plpgsql as
  $$ begin begin execute q; exception when others then
       if sqlerrm !~ pat then raise exception 'FAILED: % (wrong reason: %)', what, sqlerrm; end if;
       raise notice 'ok - % (%)', what, sqlerrm; return; end; raise exception 'FAILED: %', what; end $$;
create function pg_temp.gone(i int) returns boolean language sql as
  $$ select not exists (select 1 from auth.users where id = pg_temp.u(i)) and not exists (select 1 from profiles where id = pg_temp.u(i)) $$;
-- Pretend Stripe finished everything it was asked to do.
create function pg_temp.stripe() returns void language sql as
  $$ select task_done(id, true, case kind when 'capture' then 'captured' when 'expire_session' then 'expired' else 'refunded' end, 805, 'ref', null)
       from stripe_tasks where status = 'pending' order by id;
     update outbox set status = 'sent' where status = 'pending' $$;

select pg_temp.at('2027-01-04 15:00');   -- Monday, sign-ups are open
insert into auth.users (id, email) values (pg_temp.u(1), 'organizer@example.com');
select pg_temp.as_user(1);
do $$ begin for i in 2..9 loop
  perform admin_invite('312-555-000' || i, 'P' || i, array['friday']);
  insert into auth.users (id, email, raw_user_meta_data)
    select pg_temp.u(i), 'p' || i || '@example.com', jsonb_build_object('invite', token) from invites where phone = '+1312555000' || i;
end loop; end $$;

-- The waiver
select pg_temp.as_user(2);
select pg_temp.check((get_home()->'waiver'->>'text') like 'I am 18 or older.%' and get_home()->'me'->>'waiver' = 'false', 'a new member is shown the waiver');
select pg_temp.check(redeem_invite('312-555-0002', 'Player 2', false, null, 2)->>'error' like '%accept the waiver%'
  and redeem_invite('312-555-0002', 'Player 2', true, null, 1)->>'error' like '%waiver has changed%'
  and redeem_invite('312-555-0002', 'Player 2', true)->>'error' like '%waiver has changed%', 'joining needs the waiver, with the wording they were shown');
select pg_temp.check(not exists (select 1 from waiver_acceptances), 'nothing is recorded until they accept');
do $$ begin for i in 2..9 loop
  perform pg_temp.as_user(i); perform redeem_invite('312-555-000' || i, 'Player ' || i, true, null, 2);
  perform pg_temp.as_user(1); perform admin_set_membership(pg_temp.u(i), 'friday', 'approved');
end loop; end $$;
select pg_temp.as_user(2); select save_profile('Renamed', '312-555-0002', true, null, 2);
select pg_temp.check(count(*) = 1 and min(full_name) = 'Player 2' and min(email) = 'p2@example.com' and min(version) = 2
  and min(waiver_text) = current_waiver()->>'text' and min(accepted_at) = clock(), 'the exact text, name, email and time are kept, once')
  from waiver_acceptances where user_id = pg_temp.u(2);
select pg_temp.check(get_home()->'waiver' = 'null'::jsonb and get_home()->'me'->>'waiver' = 'true', 'a member who accepted is not asked again');

create temp table game as select (make_game('friday', '2027-01-08')).id as g;
update profiles set waiver_version = 1 where id = pg_temp.u(9);
select pg_temp.check(claim_spot(pg_temp.u(9), g)->>'error' like '%finish your profile%', 'no new spot until the new waiver is accepted') from game;
select pg_temp.as_user(9);
select pg_temp.refused($$select save_profile('P9', '312-555-0009', false, null, 2)$$, 'accept the waiver', 'a member has to accept the new wording');
select pg_temp.refused($$select save_profile('P9', '312-555-0009', true, null, 1)$$, 'waiver has changed', 'accepting an old wording does not count');
select pg_temp.refused($$select save_profile('P9', '312-555-0009', true)$$, 'waiver has changed', 'a page that does not say which wording it showed does not count');

-- Deleting: who and when
select pg_temp.as_user(3);
select pg_temp.refused($$select admin_delete_person(pg_temp.u(4))$$, 'Only the organizer', 'players cannot delete anyone');
select pg_temp.as_user(1);
select pg_temp.refused($$select admin_delete_person(pg_temp.u(1))$$, 'yourself', 'an organizer cannot delete themselves');
select admin_set_organizer(pg_temp.u(8), true);
select pg_temp.refused($$select admin_delete_person(pg_temp.u(8))$$, 'organizer first', 'an organizer has to be removed as organizer first');
select admin_set_organizer(pg_temp.u(8), false);

-- Nothing owed: gone at once, with the invitation; the waiver stays
select pg_temp.check(admin_delete_person(pg_temp.u(3))->>'done' = 'true' and pg_temp.gone(3), 'someone with nothing to settle is deleted at once');
select pg_temp.check(not exists (select 1 from invites where phone = '+13125550003'), 'their invitation is deleted too');
select pg_temp.check((select user_id is null and deleted_at = clock() from waiver_acceptances where email = 'p3@example.com'), 'the waiver they accepted is kept');
select pg_temp.as_user(3);
select pg_temp.refused($$select get_home()$$, 'sign in again', 'a phone still signed in to the deleted account is signed out');
select pg_temp.as_user(1);
select pg_temp.check(admin_invite('312-555-0003', null, array['friday'])->>'state' = 'ok', 'they can be invited again later');

-- A paid spot in a coming game: the organizer decides about the refund first
create temp table paid as select (claim_spot(pg_temp.u(4), g)->>'registration_id')::bigint as r from game;
select attach_checkout(r, 'cs4', 'u'), payment_completed('cs4', r, 'pi4', 805, true) from paid;
select pg_temp.refused($$select admin_delete_person(pg_temp.u(4))$$, 'Remove them from that game first', 'a paid spot has to be dealt with first');
select pg_temp.check((select not blocked and delete_requested_at is null from profiles where id = pg_temp.u(4)), 'and nothing has changed for them');
select admin_remove(r, true) from paid;
select pg_temp.check(admin_delete_person(pg_temp.u(4))->>'done' = 'false' and not pg_temp.gone(4), 'they wait while the refund is on its way');
select pg_temp.check((select blocked from profiles where id = pg_temp.u(4)) and claim_spot(pg_temp.u(4), g) ? 'error', 'and are locked out meanwhile') from game;
select tick_db();
select pg_temp.check(not pg_temp.gone(4), 'the every-minute job does not delete someone who is owed money');
select task_done(id, true, 'refunded', 805, 'ref', null) from stripe_tasks where status = 'pending'; select tick_db();
select pg_temp.check(not pg_temp.gone(4), 'they are told about the refund before the account goes');
select pg_temp.stripe(); select tick_db();
select pg_temp.check(pg_temp.gone(4), 'once refunded, the every-minute job finishes the deletion');
select pg_temp.check(count(*) = 2 and count(user_id) = 0 and sum(case kind when 'refunded' then -amount_cents else amount_cents end) = 0,
  'the charge and the refund stay on record, without a name') from payment_events where stripe_ref in ('pi4','ref');
select refund_failed('ref', 'pi4', 'lost_or_stolen_card');
select pg_temp.check((select body like '%former player%search for pi4 in Stripe%' from outbox where title = 'A refund came back'),
  'if the bank sends that refund back later, the organizer can still find out whose it was');
select pg_temp.check(admin_payments() is not null and admin_board(g) is not null and admin_members() is not null, 'the organizer''s screens still work') from game;

-- An open payment page is closed first, and money paid on it at the last second is given back
create temp table open5 as select (claim_spot(pg_temp.u(5), g)->>'registration_id')::bigint as r from game;
select attach_checkout(r, 'cs5', 'u') from open5;
select pg_temp.check(admin_delete_person(pg_temp.u(5))->>'done' = 'false', 'someone on the payment page is not deleted under it');
select payment_completed('cs5', r, 'pi5', 805, true) from open5;
select tick_db();
select pg_temp.check(not pg_temp.gone(5) and (select pay_state = 'refund_pending' from registrations, open5 where id = r), 'a last-second payment is on its way back first');
select pg_temp.stripe(); select tick_db();
select pg_temp.check(pg_temp.gone(5), 'and then they are deleted');

-- A failed refund keeps them until someone has looked at it; unblocking calls the deletion off
create temp table paid6 as select (claim_spot(pg_temp.u(6), g)->>'registration_id')::bigint as r from game;
select attach_checkout(r, 'cs6', 'u'), payment_completed('cs6', r, 'pi6', 805, true) from paid6;
select admin_remove(r, true) from paid6;
update stripe_tasks set status = 'failed' where registration_id = (select r from paid6);
select admin_delete_person(pg_temp.u(6)); select tick_db();
select pg_temp.check(not pg_temp.gone(6), 'a refund that failed is not forgotten');
select pg_temp.refused($$select admin_set_organizer(pg_temp.u(6), true)$$, 'being deleted', 'someone being deleted cannot be made an organizer');
select admin_block(pg_temp.u(6), false);
select pg_temp.check((select delete_requested_at is null and not blocked from profiles where id = pg_temp.u(6)), 'the organizer can change their mind while it waits');

-- After a game: a refund is still possible for a day, because the organizer can cancel it
create temp table paid7 as select (claim_spot(pg_temp.u(7), g)->>'registration_id')::bigint as r from game;
select attach_checkout(r, 'cs7', 'u'), payment_completed('cs7', r, 'pi7', 805, true) from paid7;
select pg_temp.at('2027-01-09 09:00'); select tick_db(); select pg_temp.stripe();
select pg_temp.check(admin_delete_person(pg_temp.u(7))->>'done' = 'false', 'someone who played last night waits until the game can no longer be cancelled');
select pg_temp.at('2027-01-10 09:00'); select tick_db();
select pg_temp.check(pg_temp.gone(7), 'and is deleted the day after');
-- One broken clean-up step doesn't undo the other
insert into outbox (user_id, kind, title, body, status, created_at) values (pg_temp.u(2), 'x', 'old', 'b', 'sent', clock() - interval '91 days');
create function pg_temp.boom() returns trigger language plpgsql as $$ begin if old.kind = 'x' then raise exception 'boom'; end if; return old; end $$;
create trigger boom before delete on outbox for each row execute function pg_temp.boom();
insert into auth.users (id, email) values (pg_temp.u(11), 'organizer@example.com'); update profiles set is_admin = false, delete_requested_at = clock() where id = pg_temp.u(11);
select tick_db();
select pg_temp.check(pg_temp.gone(11) and (select last_tick_error like '%boom%' from settings), 'a problem while clearing messages does not undo a deletion');
drop trigger boom on outbox; select tick_db();
select pg_temp.check((select last_tick_error is null from settings where id = 1), 'the every-minute job reports no problem');

-- Joined twice with different numbers: neither invitation outlives the person
select admin_set_membership(pg_temp.u(9), 'friday', 'removed'); select admin_invite('312-555-0109', 'P9 again', array['friday']);
select pg_temp.as_user(9); select redeem_invite('312-555-0109', 'P9', true, token, 2) from invites where phone = '+13125550109';
-- A member who types someone else's invited number can't take that invitation down with them
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(10), 'p10@example.com', jsonb_build_object('invite', token) from invites where phone = '+13125550003';
update profiles set phone = '+13125550003' where id = pg_temp.u(10);
select pg_temp.as_user(1);
select admin_delete_person(pg_temp.u(9)), admin_delete_person(pg_temp.u(10));
select pg_temp.check(pg_temp.gone(9) and pg_temp.gone(10) and not exists (select 1 from invites where phone in ('+13125550009','+13125550109')), 'every invitation the person used is deleted');
select pg_temp.check(exists (select 1 from invites where phone = '+13125550003'), 'an invitation that belongs to someone else stays');

-- Clearing old details
select admin_invite('312-555-0999', 'Never came', array['friday']);     -- runs out Jan 24
insert into outbox (user_id, kind, title, body, status, created_at) values (pg_temp.u(2), 'x', 'old', 'b', 'sent', clock() - interval '91 days'),
  (pg_temp.u(2), 'x', 'recent', 'b', 'sent', clock() - interval '89 days');
select tick_db();
select pg_temp.check((select array_agg(title::text) from outbox where kind = 'x') = '{recent}', 'messages are deleted after 90 days');
select pg_temp.at('2027-02-22 09:00'); select tick_db();
select pg_temp.check(exists (select 1 from invites where phone = '+13125550999'), 'an unused invitation is kept for a while after it runs out');
select pg_temp.at('2027-02-24 09:00'); select tick_db();
select pg_temp.check(not exists (select 1 from invites where phone = '+13125550999') and exists (select 1 from invites where phone = '+13125550002'),
  'an unused invitation is deleted 30 days after it runs out, and used ones stay');
select pg_temp.at('2030-01-03 09:00'); select tick_db();
select pg_temp.check(exists (select 1 from waiver_acceptances where email = 'p3@example.com'), 'a deleted person''s waiver is kept for almost 3 years');
select pg_temp.at('2030-01-05 09:00'); select tick_db();
select pg_temp.check(not exists (select 1 from waiver_acceptances where email = 'p3@example.com')
  and exists (select 1 from waiver_acceptances where email = 'p2@example.com'), 'and then deleted, while members'' waivers stay');
do $$ begin raise notice 'ALL PRIVACY TESTS PASSED'; end $$;
