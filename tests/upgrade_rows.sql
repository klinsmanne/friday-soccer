-- Example rows for tests/upgrade.sh, which fails if a table has no row, or a column holds nothing but its default.
-- It also runs on the version that is on main, which doesn't have a table or column you are just adding. Put those in an \if, like this:
--   select to_regclass('public.new_table') is not null as ready \gset
--   \if :ready
--   insert into new_table ...;
--   \endif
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
-- Columns that are only filled at some moment in real life
update settings set last_tick_at = clock(), last_tick_error = 'example';
update profiles set delete_requested_at = clock() where email = 'two@example.com';
update games set cancelled_at = clock(), cancel_reason = 'Rain', captured_at = clock(), motm_state = 'closed', motm_closes_at = clock();
update registrations set paid_at = clock(), reserved_by = 'motm', late_drop_refund = 'pending', hold_expires_at = clock(), offer_started_at = clock(),
  offer_expires_at = clock(), ended_at = clock(), stripe_check_at = clock();
update stripe_tasks set session_id = 'cs_1', last_error = 'example', done_at = clock();
update outbox set taken_at = clock(), sent_at = clock();
update motm_winners set reserved_game_id = game_id;
update invites set created_by = '00000000-0000-0000-0000-000000000001', sent_at = clock(), used_at = clock(), used_by = '00000000-0000-0000-0000-000000000002';
update waiver_acceptances set deleted_at = clock();
-- Settings and marks that differ from their default, so that a column that is dropped and added again is noticed
update settings set offer_minutes = 90, late_offer_minutes = 20, late_window_hours = 5, quiet_start = '23:00', quiet_end = '08:00', reminder_time = '08:00';
update categories set active = false, max_players = 16, duration_minutes = 80, opens_dow = 2, opens_time = '15:00', close_minutes_before = 60,
  drop_deadline_time = '19:00', motm_enabled = false, motm_close_dow = 2, motm_close_time = '11:00' where id = 'friday';
update profiles set blocked = true where email = 'two@example.com';
update games set opened_notified = true, reminder_sent = true, closed_processed = true, is_test = true, motm_reminded = true;
update registrations set offer_reminded = true, is_manual = true;
update stripe_tasks set status = 'failed', attempts = 3, takes = 2;
update outbox set status = 'failed', attempts = 3;
update invites set accounts = 1, wrong_tries = 2;
