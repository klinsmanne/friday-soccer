-- One or more rows in every table, for tests/upgrade.sh. It runs on the version of the database that is on main.
-- Every column that may be empty but holds something in real life has a value here, so losing it is noticed.
set test.now = '2027-01-04 15:00 America/Chicago';
set session_replication_role = replica;      -- plain rows only: no account rules, no order of tables to follow
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'one@example.com'), ('00000000-0000-0000-0000-000000000002', 'two@example.com');
insert into profiles (id, email, full_name, phone, waiver_accepted_at, waiver_version, is_admin)
  values ('00000000-0000-0000-0000-000000000001', 'one@example.com', 'One Organizer', '+13125550101', clock(), 2, true),
         ('00000000-0000-0000-0000-000000000002', 'two@example.com', 'Two Player', '+13125550102', clock() - interval '90 days', 1, false);
insert into memberships (user_id, category_id, status, decided_at, decided_by)
  values ('00000000-0000-0000-0000-000000000002', 'friday', 'approved', clock(), '00000000-0000-0000-0000-000000000001');
update settings set admin_email = 'one@example.com', club_name = 'Changed by the organizer', hold_minutes = 12;
update categories set price_cents = 950, location = 'Changed by the organizer' where id = 'friday';
select make_game('friday', '2027-01-08');
insert into registrations (game_id, user_id, status, checkout_session_id, checkout_url, payment_intent_id, pay_state, amount_cents)
  select id, '00000000-0000-0000-0000-000000000002', 'confirmed', 'cs_1', 'https://example.com', 'pi_1', 'captured', 950 from games;
insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
  select r.id, r.game_id, r.user_id, 'charged', 950, 'pi_1' from registrations r;
insert into stripe_tasks (registration_id, kind, reason, payment_intent_id) select id, 'release_or_refund', 'example', 'pi_1' from registrations;
insert into outbox (user_id, kind, title, body) values ('00000000-0000-0000-0000-000000000002', 'example', 'Title', 'Body');
insert into push_subscriptions (endpoint, user_id, p256dh, auth) values ('https://push.example.com/1', '00000000-0000-0000-0000-000000000002', 'k', 'a');
insert into app_secrets (key, value) values ('example', 'kept');
insert into motm_votes (game_id, voter_id, candidate_id) select id, '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002' from games;
insert into motm_winners (game_id, user_id, votes) select id, '00000000-0000-0000-0000-000000000002', 5 from games;
insert into ideas (user_id, body) values ('00000000-0000-0000-0000-000000000002', 'An idea');
insert into invites (phone, name, category_ids, token, expires_at) values ('+13125550103', 'Three', '{friday}', 'token-3', clock() + interval '7 days');
insert into waiver_acceptances (user_id, full_name, email, version, waiver_text)
  values ('00000000-0000-0000-0000-000000000002', 'Two Player', 'two@example.com', 1, 'The first waiver');
