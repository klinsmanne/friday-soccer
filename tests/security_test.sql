-- Security rule checks. Run by tests/security.sh on a throwaway local database.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as
  $$ begin if not coalesce(ok,false) then raise exception 'FAILED: %', what; end if; raise notice 'ok - %', what; end $$;
create function pg_temp.u(i int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid $$;
create function pg_temp.as_user(i int, claims text default '') returns void language sql as
  $$ select set_config('request.jwt.claim.sub', pg_temp.u(i)::text, false), set_config('request.jwt.claims', claims, false) $$;
create function pg_temp.refused(q text, what text) returns void language plpgsql as
  $$ begin begin execute q; exception when others then raise notice 'ok - % (%)', what, sqlerrm; return; end; raise exception 'FAILED: %', what; end $$;
select set_config('test.now', '2026-10-13 15:00 America/Chicago', false);
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(i), case when i = 1 then 'organizer@example.com' else 'p' || i || '@example.com' end, auth.test_invited() from generate_series(1, 5) i;
update profiles set full_name = 'P', waiver_accepted_at = now(), waiver_version = 2;
insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles where id <> pg_temp.u(5);
create temp table t as select (make_game('friday', '2026-10-16')).id as g;

-- Who may call what
select pg_temp.check(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace, unnest(array['anon','authenticated']) r
  where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege(r, c.oid, 'select,insert,update,delete')), 'visitors and players cannot touch any table');
select pg_temp.check(not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity), 'row level security is on for every table');
select pg_temp.check((select array_agg(p.proname::text order by p.proname::text) from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname <> 'clock' and has_function_privilege('anon', p.oid, 'execute')) = array['invite_status','public_config'], 'visitors can call only public_config and invite_status');
select pg_temp.check(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname <> 'clock'
  and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not like 'admin\_%'
  and p.proname not in ('get_home','my_history','save_profile','request_membership','redeem_invite','invite_status','drop_out','save_push','remove_push','public_config','motm_vote','motm_history','send_idea')),
  'players can call only the player and organizer functions');
select pg_temp.check(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%'
  and p.prosrc not like '%require_admin()%'), 'every organizer function checks for an organizer');

-- Sessions
select pg_temp.as_user(2, '{"amr":[{"method":"otp","timestamp":1}]}');
select pg_temp.check(get_home() is not null, 'emailed-code session works');
select pg_temp.as_user(2, '{"amr":[{"method":"password","timestamp":1}]}');
select pg_temp.refused('select get_home()', 'password session refused');
select pg_temp.as_user(2, '{"is_anonymous":true}');
select pg_temp.refused('select get_home()', 'anonymous session refused');

-- Two payments for one sign-up
select claim_spot(pg_temp.u(2), g) from t;
select pg_temp.check(payment_completed('cs_a', r.id, 'pi_a', 805, false)->>'result' = 'confirmed', 'first payment confirms the spot') from registrations r;
select pg_temp.check(payment_completed('cs_b', r.id, 'pi_b', 805, false)->>'result' = 'duplicate', 'second payment is a duplicate') from registrations r;
select pg_temp.check(payment_completed('cs_b', r.id, 'pi_b', 805, false)->>'result' = 'already', 'repeated notice changes nothing') from registrations r;
select pg_temp.check((select count(*) = 1 and min(x->>'payment_intent_id') = 'pi_b' from jsonb_array_elements(take_tasks(8)) x), 'only the extra payment is returned');
select task_done((x->>'id')::bigint, true, 'released', 805, 'pi_b', null) from jsonb_array_elements(take_tasks(8)) x;
select pg_temp.check((select status = 'confirmed' and pay_state = 'authorized' and payment_intent_id = 'pi_a' from registrations), 'the original payment stays in place');
select set_config('test.now', '2026-10-15 20:00:30 America/Chicago', false);
select pg_temp.as_user(2);
select drop_out(g) from t;
select pg_temp.check((select kind = 'capture' and payment_intent_id is null from stripe_tasks order by id desc limit 1), 'a drop just after the deadline is still charged');
select set_config('test.now', '2026-10-13 15:00 America/Chicago', false);

-- Repeated sign-up and drop
update games set price_cents = 0;
do $$ declare e text; n int := 0; begin
  perform pg_temp.as_user(3);
  for i in 1..10 loop
    e := claim_spot(pg_temp.u(3), (select g from t))->>'error';
    if e is null then n := n + 1; perform drop_out((select g from t)); end if;
  end loop;
  perform pg_temp.check(n = 6, 'repeated sign-up and drop is limited');
end $$;

-- Blocked people and organizers
select pg_temp.as_user(1);
select admin_block(pg_temp.u(4), true);
select pg_temp.refused('select admin_add((select g from t), pg_temp.u(4))', 'blocked player cannot be added');
select admin_set_organizer(pg_temp.u(3), true);
select pg_temp.refused('select admin_block(pg_temp.u(3), true)', 'an organizer must be removed as organizer before being blocked');
update profiles set blocked = true where id = pg_temp.u(3);
select pg_temp.as_user(3);
select pg_temp.refused('select admin_members()', 'a blocked organizer has no organizer powers');
select pg_temp.as_user(4);
select pg_temp.refused('select request_membership(''wednesday'')', 'blocked player cannot send requests');
select pg_temp.as_user(5);
select pg_temp.refused('select motm_history()', 'non-member sees no names in Man of the Match');
select pg_temp.check(get_home()->'sections' = '[]'::jsonb, 'non-member sees no games');

-- Notifications
select pg_temp.refused('select save_push(''https://attacker.example/x'', ''a'', ''b'')', 'unknown push address refused');
select pg_temp.refused('select save_push(''https://fcm.googleapis.com.attacker.example/x'', ''a'', ''b'')', 'look-alike push address refused');
select save_push('https://web.push.apple.com/' || i, 'a', 'b') from generate_series(1, 9) i;
select pg_temp.check((select count(*) = 5 from push_subscriptions), 'at most five devices per person');
select pg_temp.check((select count(*) = 1 from push_subscriptions where endpoint like '%/9'), 'the newest device is kept');
update outbox set status = 'sending', attempts = 5, taken_at = clock() - interval '1 hour';
select pg_temp.check(take_outbox(5) = '[]'::jsonb, 'a stuck message is not sent again');
select pg_temp.check(not exists (select 1 from outbox where status = 'sending'), 'a stuck message is marked as failed');
-- Ideas for the app: person 2 is a member, 4 is blocked, 5 was never approved
select pg_temp.as_user(4);
select pg_temp.refused('select send_idea(''x'')', 'blocked player cannot send ideas');
select pg_temp.as_user(5);
select pg_temp.refused('select send_idea(''x'')', 'non-member cannot send ideas');
select pg_temp.as_user(2);
select pg_temp.refused('select send_idea(E'' \n'')', 'an empty idea is refused');
select pg_temp.refused('select send_idea(repeat(''x'', 501))', 'an idea over 500 characters is refused');
select send_idea('  Show the weather ' || i || E'\n') from generate_series(1, 5) i;
select send_idea('Show the weather 5');
select pg_temp.check((select count(*) = 5 and min(body) = 'Show the weather 1' from ideas), 'ideas are saved, and the same one sent twice is kept once');
select pg_temp.refused('select send_idea(''one more'')', 'at most five ideas a day');
select pg_temp.refused('select admin_ideas()', 'players cannot read ideas');
select pg_temp.refused('select admin_delete_idea(1)', 'players cannot delete ideas');
select pg_temp.as_user(1);
select pg_temp.check((select count(*) = 5 from jsonb_array_elements(admin_ideas())), 'organizers read every idea');
select admin_delete_idea((select min(id) from ideas));
select pg_temp.check((select count(*) = 4 from ideas), 'organizers delete an idea');
insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.u(9), 'p9@example.com', auth.test_invited());
insert into ideas (user_id, body) values (pg_temp.u(9), 'x');
select admin_delete_person(pg_temp.u(9));
select pg_temp.check((select count(*) = 4 from ideas) and not exists (select 1 from auth.users where id = pg_temp.u(9)), 'a person''s ideas go when their account does');
do $$ begin raise notice 'ALL SECURITY RULE TESTS PASSED'; end $$;
