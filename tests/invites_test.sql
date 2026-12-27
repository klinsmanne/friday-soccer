-- Invite-only access. Run by tests/run.sh on a throwaway local database.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as
  $$ begin if not coalesce(ok,false) then raise exception 'FAILED: %', what; end if; raise notice 'ok - %', what; end $$;
create function pg_temp.u(i int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid $$;
create function pg_temp.as_user(i int) returns void language sql as $$ select set_config('request.jwt.claim.sub', pg_temp.u(i)::text, false) $$;
create function pg_temp.at(t text) returns void language sql as $$ select set_config('test.now', t || ' America/Chicago', false) $$;
create function pg_temp.refused(q text, what text) returns void language plpgsql as
  $$ begin begin execute q; exception when others then raise notice 'ok - % (%)', what, sqlerrm; return; end; raise exception 'FAILED: %', what; end $$;
create function pg_temp.tok(p text) returns text language sql as $$ select token from invites where phone = p $$;
create function pg_temp.start(i int, p_token text) returns void language sql as
  $$ insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.u(i), 'p' || i || '@example.com', jsonb_build_object('invite', p_token)) $$;

create function pg_temp.redeem(ph text, tok text default null) returns jsonb language sql volatile as $$ select redeem_invite(ph, 'Sam', true, tok, 2) $$;

select pg_temp.at('2027-01-04 12:00');
insert into auth.users (id, email) values (pg_temp.u(1), 'organizer@example.com');
select pg_temp.check((select is_admin from profiles where id = pg_temp.u(1)), 'an organizer email needs no invitation');

-- Phone numbers
select pg_temp.check(norm_phone('(312) 555-0142') = '+13125550142' and norm_phone('+1 312.555.0142') = '+13125550142'
  and norm_phone('1-312-555-0142') = '+13125550142' and norm_phone('+44 7700 900123') = '+447700900123', 'every way of writing a number gives the same number');
select pg_temp.check(num_nulls(norm_phone('555-0142'), norm_phone(''), norm_phone(null), norm_phone('312 555 0142 ext 4'),
  norm_phone('012-555-0142'), norm_phone('call me')) = 6, 'things that are not a mobile number are refused');

select pg_temp.check(norm_phone(E'\u202a+1\u00a0(312)\u00a0555\u20110142\u202c') = '+13125550142', 'a number pasted from a contact card works');

-- Inviting
select pg_temp.as_user(1);
select pg_temp.check(admin_invite('312-555-0002', 'Sam', array['friday'])->>'state' = 'ok', 'organizer invites a number');
select pg_temp.refused($$select admin_invite('12', null, array['friday'])$$, 'a bad number cannot be invited');
select pg_temp.refused($$select admin_invite('312-555-0003', null, array['nope'])$$, 'an unknown group cannot be offered');
select pg_temp.refused($$select admin_invite('312-555-0003', null, null)$$, 'a group has to be chosen');
create temp table first as select pg_temp.tok('+13125550002') as t;
select admin_invite('(312) 555 0002', null, array['friday','wednesday']);
select pg_temp.check(count(*) = 1 and min(token) = (select t from first) and min(name) = 'Sam', 'inviting a number again keeps the same link and name') from invites;
select admin_invite_sent(id) from invites;
select pg_temp.check((admin_members()->'invites'->0->>'sent_at') is not null, 'organizer sees which invitations were sent');

create temp table game as select (make_game('friday', '2027-01-08')).id as g;

-- Getting an account
select pg_temp.refused($$insert into auth.users (id, email) values (pg_temp.u(9), 'stranger@example.com')$$, 'no account without an invitation');
select pg_temp.refused($$select pg_temp.start(9, 'made-up')$$, 'no account with a made-up invitation');
select pg_temp.refused($$select pg_temp.start(9, null)$$, 'no account with an empty invitation');
select pg_temp.check((select count(*) = 1 from profiles), 'refused strangers leave nothing behind');
select pg_temp.start(2, t) from first;
select pg_temp.start(i, t) from first, generate_series(3, 4) i;
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(i), 'p' || i || '@example.com', auth.test_invited() from generate_series(5, 6) i;
select pg_temp.check(invite_status(t) = 'full', 'a link that started three accounts says so') from first;
select pg_temp.refused($$select pg_temp.start(7, t) from first$$, 'one link cannot start endless accounts');

-- An account that hasn't used its invitation can do nothing
select pg_temp.as_user(2);
select pg_temp.check(get_home()->'sections' = '[]'::jsonb and not (get_home()->'me'->>'in_club')::boolean and (get_home()->'me'->>'has_invite')::boolean,
  'an account that has not used its invitation sees no games');
select pg_temp.refused($$select save_profile('Sam', null, true, array['friday'], 2)$$, 'it cannot make a profile');
select pg_temp.refused($$select request_membership('friday')$$, 'it cannot ask to join');
select pg_temp.refused($$select admin_invite('312-555-0099', null, array['friday'])$$, 'it cannot invite people');
select pg_temp.refused($$select admin_invite_cancel(1)$$, 'it cannot cancel invitations');
select pg_temp.refused($$select admin_invite_sent(1)$$, 'it cannot mark invitations');

-- Using the invitation
select pg_temp.check(pg_temp.redeem('312 555 0199')->>'error' like '%isn''t the number%', 'the wrong number is refused');
select pg_temp.check(redeem_invite('312 555 0002', 'S', true, null, 2)->>'error' like '%full name%' and redeem_invite('312 555 0002', 'Sam', false, null, 2)->>'error' like '%waiver%',
  'name and waiver are needed before the invitation is used');
select pg_temp.check((select wrong_tries = 1 and used_at is null from invites where phone = '+13125550002'), 'wrong numbers are counted');
select pg_temp.check(pg_temp.redeem('+1 (312) 555-0002')->>'ok' = 'true', 'the right number gets in, using the link the account was started with');
select pg_temp.check((select phone = '+13125550002' and full_name = 'Sam' from profiles where id = pg_temp.u(2)), 'the account is tied to the invited number');
select pg_temp.check((select count(*) = 2 from memberships where user_id = pg_temp.u(2) and status = 'pending'), 'and asks for every group in the invitation');
select pg_temp.check(get_home()->'sections' = '[]'::jsonb, 'until approved they see no games');
select pg_temp.check(claim_spot(pg_temp.u(2), g)->>'error' is not null, 'and cannot sign up or pay for one') from game;
select pg_temp.refused('select motm_history()', 'or see any names');
select pg_temp.as_user(1);
select pg_temp.refused($$select admin_add(g, pg_temp.u(2)) from game$$, 'and cannot be given a spot they could not see');
select pg_temp.as_user(2);
select pg_temp.check((select count(*) = 1 from outbox where kind = 'invite_used' and user_id = pg_temp.u(1)), 'the organizer is told');
select pg_temp.check(pg_temp.redeem('312 555 0002')->>'ok' = 'true' and (select count(*) = 1 from outbox where kind = 'invite_used'), 'a double tap is harmless');
select pg_temp.check((save_profile('Sam Player', '(312) 555-0002', true, null, 2)->>'ok') = 'true', 'the new member finishes their profile');
select save_profile('slopez', '312 555 0777', true, null, 2);
select pg_temp.check((select full_name = 'slopez' and phone = '+13125550002' from profiles where id = pg_temp.u(2)), 'players can change their name, but not the number they were invited with');
select save_profile('Sam Player', '', true, null, 2);
select pg_temp.as_user(1);
select pg_temp.check((select x->'invited' = '{"name": "Sam", "phone": "+13125550002"}' and x->>'phone' = '+13125550002' from jsonb_array_elements(admin_members()->'people') x where x->>'name' = 'Sam Player'),
  'the organizer sees who that number was invited as');
select admin_set_membership(pg_temp.u(2), c, 'approved') from unnest(array['friday','wednesday']) c;
select pg_temp.as_user(2);
select pg_temp.check(jsonb_array_length(get_home()->'sections') = 2 , 'approved once, they are in');
select pg_temp.at('2029-01-04 12:00');
select pg_temp.check(jsonb_array_length(get_home()->'sections') = 2, 'and still in two years later');
select pg_temp.at('2027-01-04 12:00');
select pg_temp.as_user(3);
select pg_temp.check(pg_temp.redeem('312 555 0002')->>'state' = 'used', 'a used link lets nobody else in, even with the right number');
select pg_temp.check(not in_club(pg_temp.u(3)), 'the second person stays out');
select pg_temp.refused($$select pg_temp.start(8, t) from first$$, 'a used link starts no accounts');

-- Guessing, expiry, cancelling, renewing
select pg_temp.as_user(1); select admin_invite('312-555-0004', null, array['friday']);
create temp table second as select pg_temp.tok('+13125550004') as t;
select pg_temp.as_user(4);
select pg_temp.redeem('312 555 1' || lpad(i::text, 3, '0'), t) from second, generate_series(1, 3) i;
select pg_temp.check(pg_temp.redeem('312 555 0999', t)->>'error' like '%1 try left%', 'people see how many tries are left') from second;
select pg_temp.check(pg_temp.redeem('312 555 0999', t)->>'state' = 'locked', 'the fifth wrong number says the link is locked') from second;
select pg_temp.check(pg_temp.redeem('312 555 0004', t)->>'state' = 'locked', 'five wrong numbers lock the link') from second;
select pg_temp.as_user(1); select admin_invite('312-555-0004', null, array['friday']);
select pg_temp.check(pg_temp.tok('+13125550004') <> t, 'inviting again after that makes a new link') from second;
select pg_temp.check(invite_status(t) = 'unknown', 'and the old one stops working') from second;
select pg_temp.at('2027-01-19 12:00');
select pg_temp.as_user(4);
select pg_temp.check(pg_temp.redeem('312 555 0004', pg_temp.tok('+13125550004'))->>'state' = 'expired', 'an invitation runs out after two weeks');
select pg_temp.as_user(1); select admin_invite('312-555-0004', null, array['friday']);
create temp table third as select pg_temp.tok('+13125550004') as t;
select pg_temp.check(invite_status(t) = 'ok', 'and can be renewed') from third;
select admin_invite_cancel(id) from invites where phone = '+13125550004';
select pg_temp.as_user(4);
select pg_temp.check(pg_temp.redeem('312 555 0004', t)->>'state' = 'unknown', 'a cancelled invitation stops working') from third;
select pg_temp.as_user(1);
select pg_temp.refused($$select admin_invite_cancel(id) from invites where phone = '+13125550002'$$, 'a used invitation cannot be cancelled');

select pg_temp.as_user(1); select admin_set_membership(pg_temp.u(3), 'friday', 'approved');
select pg_temp.as_user(3);
select pg_temp.refused($$select save_profile('P3', '(312) 555-0002', true, null, 2)$$, 'nobody can save a number that belongs to another member');
select pg_temp.check(save_profile('P3', '312 555 0003', true, null, 2)->>'ok' = 'true' and save_profile('P3', '312 555 0003', true, null, 2)->>'ok' = 'true', 'their own number is fine, twice over');
select pg_temp.as_user(1);

-- Members, removed members and blocked people
select pg_temp.refused($$select admin_invite('312-555-0002', null, array['friday'])$$, 'a member''s number cannot be invited again');
select admin_set_membership(pg_temp.u(2), c, 'removed') from unnest(array['friday','wednesday']) c;
select pg_temp.as_user(2);
select pg_temp.refused($$select request_membership('friday')$$, 'someone removed from every group needs a new invitation');
select pg_temp.check(claim_spot(pg_temp.u(2), g)->>'error' is not null and get_home()->'sections' = '[]'::jsonb, 'and loses the games at once') from game;
select pg_temp.as_user(1);
select pg_temp.refused($$select admin_add(g, pg_temp.u(2)) from game$$, 'they cannot be added to a game either');
select admin_invite('312-555-0002', null, array['friday']);
select pg_temp.as_user(2);
select pg_temp.redeem('312 555 0002', pg_temp.tok('+13125550002'));
select pg_temp.check((select array_agg(status) = '{pending}' from memberships where user_id = pg_temp.u(2) and category_id = 'friday'), 'a removed member can be invited back, and waits for approval again');
select pg_temp.as_user(1); select admin_block(pg_temp.u(2), true);
select pg_temp.refused($$select admin_invite('312-555-0002', null, array['friday'])$$, 'a blocked person''s number cannot be invited');
select admin_block(pg_temp.u(5), true); select admin_invite('312-555-0005', null, array['friday']);
select pg_temp.as_user(5);
select pg_temp.check(pg_temp.redeem('312 555 0005', pg_temp.tok('+13125550005')) ? 'error' and not in_club(pg_temp.u(5)), 'a blocked account cannot use an invitation');

-- One account, two invitations; and a new number
select pg_temp.as_user(1); select admin_invite('312-555-0006', 'Ana', array['friday']); select admin_invite('312-555-0007', 'Ana', array['friday']);
create temp table two as select pg_temp.tok('+13125550006') as a, pg_temp.tok('+13125550007') as b;
select pg_temp.as_user(6);
select pg_temp.redeem('312 555 0006', a) from two;
select pg_temp.check(pg_temp.redeem('312 555 0007', b)->>'ok' = 'true' and invite_status(b) = 'ok', 'someone already in does not use up another invitation') from two;
select pg_temp.as_user(1); select admin_set_membership(pg_temp.u(6), 'friday', 'declined');
select pg_temp.as_user(6); select pg_temp.redeem('312 555 0007', b) from two;
select pg_temp.as_user(1);
select pg_temp.check((select x->'invited'->>'phone' = '+13125550007' from jsonb_array_elements(admin_members()->'people') x where x->>'id' = pg_temp.u(6)::text),
  'joining again with another number works, and the organizer sees the new one');
select pg_temp.refused($$select admin_set_phone(pg_temp.u(6), '312-555-0002')$$, 'a number belongs to one person');
select pg_temp.refused($$select admin_set_phone(pg_temp.u(6), '312-555-0008')$$, 'the number on a request cannot be changed before approval');
select admin_set_membership(pg_temp.u(6), 'friday', 'approved');
select admin_set_phone(pg_temp.u(6), '312-555-0008');
select pg_temp.refused($$select admin_set_membership(pg_temp.u(6), 'friday', 'declined')$$, 'an old request screen cannot decline someone already approved');
select pg_temp.check((select phone = '+13125550008' from profiles where id = pg_temp.u(6)) and admin_invite('312-555-0007', null, array['friday']) is not null,
  'an organizer can change a member''s number, and the old one is free again');
select pg_temp.as_user(6);
select pg_temp.refused($$select admin_set_phone(pg_temp.u(6), '312-555-0009')$$, 'players cannot change numbers themselves');

-- One number, one member
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(i), 'p' || i || '@example.com', auth.test_invited() from generate_series(10, 12) i;
insert into memberships (user_id, category_id, status) values (pg_temp.u(10), 'friday', 'approved');     -- a member from before invitations, no number
update profiles set full_name = 'Old Member', waiver_accepted_at = now() where id = pg_temp.u(10);
select pg_temp.as_user(1); select admin_invite('312-555-0010', null, array['friday']);
select pg_temp.as_user(10);
select pg_temp.refused($$select save_profile('Old Member', '312-555-0010', true, null, 2)$$, 'an invited number is kept for the person invited');
select pg_temp.check(save_profile('Nick', '', true, null, 2)->>'ok' = 'true', 'a member with no number can still change their name');
select pg_temp.refused($$select save_profile('Nick', 'abc', true, null, 2)$$, 'a bad phone number is not saved');
update profiles set phone = '312-555-2102 (cell)' where id = pg_temp.u(10);
select pg_temp.check(save_profile('Nicky', '312-555-2102 (cell)', true, null, 2)->>'ok' = 'true', 'so can one with an old number that isn''t valid');
update profiles set phone = '+13125550010' where id = pg_temp.u(10);
select pg_temp.as_user(11);
select pg_temp.check(pg_temp.redeem('312 555 0010', pg_temp.tok('+13125550010'))->>'error' like '%already has this number%' and not in_club(pg_temp.u(11)),
  'an invitation cannot give a second person a member''s number');
update memberships set status = 'removed' where user_id = pg_temp.u(10);
select pg_temp.redeem('312 555 0010', pg_temp.tok('+13125550010'));
select pg_temp.as_user(1);
select pg_temp.refused($$select admin_set_membership(pg_temp.u(10), 'friday', 'approved')$$, 'and the old account cannot be let back in beside the new one');
select pg_temp.check((select count(*) = 1 from profiles where phone = '+13125550010' and in_club(id)), 'one number, one person');
select pg_temp.check(norm_phone('+44 (0)7700 900123') = '+447700900123' and norm_phone('(+1) 312 555 0201') = '+13125550201', 'international ways of writing a number work');

-- A name can't add lines to the organizer's messages
insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.u(13), 'p13@example.com', auth.test_invited());
select admin_invite('312-555-0013', E'Eve\nSmith', array['friday']);
select pg_temp.check((select name = 'Eve Smith' from invites where phone = '+13125550013'), 'an invited name stays on one line');
select pg_temp.as_user(13);
select redeem_invite('312 555 0013', E' Eve\r\nBcc: x\u2028y\u202e ', true, pg_temp.tok('+13125550013'), 2);
select pg_temp.check((select full_name = 'Eve Bcc: x y' from profiles where id = pg_temp.u(13)), 'line breaks in a new player''s name become spaces');
select pg_temp.refused($$select save_profile(E'\n\t\n', '', true, null, 2)$$, 'a name of only line breaks is not a name');
select save_profile(E'Zoë\tO''Neil\n李', '', true, null, 2);
select pg_temp.check((select full_name = 'Zoë O''Neil 李' from profiles where id = pg_temp.u(13)), 'and in a changed name, with accents and other scripts kept');
do $$ begin raise notice 'ALL INVITATION TESTS PASSED'; end $$;
