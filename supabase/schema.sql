-- =====================================================================
-- Midwest FC — database schema and game rules
-- Paste this whole file into Supabase → SQL Editor → Run.
-- It is safe to run again: it updates functions in place and only
-- creates tables that don't exist yet.
-- All times are Central Time (America/Chicago).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

-- Club-wide settings (one row).
create table if not exists public.settings (
  id                  int primary key default 1 check (id = 1),
  club_name           text not null default 'Midwest FC',
  admin_email         text not null default 'organizer@example.com',   -- organizer email(s), comma-separated (set yours after installing)
  hold_minutes        int  not null default 10 check (hold_minutes between 5 and 60),
  offer_minutes       int  not null default 120 check (offer_minutes between 10 and 1440),
  late_offer_minutes  int  not null default 30 check (late_offer_minutes between 5 and 240),
  late_window_hours   int  not null default 6 check (late_window_hours between 0 and 72),
  quiet_start         time not null default '22:00',
  quiet_end           time not null default '09:00',
  reminder_time       time not null default '09:00',
  updated_at          timestamptz not null default now()
);
-- When the every-minute job last ran, and what went wrong if a game couldn't be processed.
alter table public.settings add column if not exists last_tick_at timestamptz;
alter table public.settings add column if not exists last_tick_error text;
alter table public.settings add column if not exists last_webhook_at timestamptz not null default now();
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- Game categories (Friday Games, Wednesday Games, …) with the defaults new games use.
create table if not exists public.categories (
  id                    text primary key,                -- 'friday', 'wednesday'
  name                  text not null,                   -- 'Friday Games'
  badge                 text not null,                   -- 'FRI'
  sort                  int  not null default 0,
  active                boolean not null default true,
  location              text not null default 'Ackerman Soccer',
  price_cents           int  not null default 805 check (price_cents >= 50),
  max_players           int  not null default 18 check (max_players between 2 and 100),
  kickoff_time          time not null default '22:00',
  duration_minutes      int  not null default 90 check (duration_minutes between 15 and 600),
  opens_dow             int  not null default 1 check (opens_dow between 0 and 6),   -- 0=Sun … 6=Sat
  opens_time            time not null default '14:00',
  close_minutes_before  int  not null default 120 check (close_minutes_before between 0 and 2880),
  drop_deadline_dow     int  not null default 4 check (drop_deadline_dow between 0 and 6),
  drop_deadline_time    time not null default '20:00'
);
insert into public.categories (id, name, badge, sort, kickoff_time, opens_dow, opens_time, drop_deadline_dow, drop_deadline_time)
values ('friday', 'Friday Games', 'FRI', 1, '22:00', 1, '14:00', 4, '20:00'),
       ('wednesday', 'Wednesday Games', 'WED', 2, '20:00', 1, '14:00', 2, '20:00')
on conflict (id) do nothing;
-- Man of the Match: voting closes on this weekday/time after each game (default Monday 10 AM).
alter table public.categories add column if not exists motm_enabled    boolean not null default true;
alter table public.categories add column if not exists motm_close_dow  int not null default 1 check (motm_close_dow between 0 and 6);
alter table public.categories add column if not exists motm_close_time time not null default '10:00';

create table if not exists public.profiles (
  id                  uuid primary key references auth.users (id) on delete cascade,
  email               text not null,
  full_name           text,
  phone               text,
  waiver_accepted_at  timestamptz,
  is_admin            boolean not null default false,
  blocked             boolean not null default false,
  created_at          timestamptz not null default now()
);

-- Who is an approved member of which category. Only the organizer approves.
create table if not exists public.memberships (
  user_id       uuid not null references public.profiles (id) on delete cascade,
  category_id   text not null references public.categories (id) on delete cascade,
  status        text not null check (status in ('pending','approved','declined','removed')),
  requested_at  timestamptz not null default now(),
  decided_at    timestamptz,
  decided_by    uuid references public.profiles (id) on delete set null,
  primary key (user_id, category_id)
);

create table if not exists public.games (
  id                bigint generated always as identity primary key,
  category_id       text not null references public.categories (id),
  kickoff_at        timestamptz not null,
  ends_at           timestamptz not null,
  location          text not null,
  price_cents       int  not null,
  max_players       int  not null,
  opens_at          timestamptz not null,
  closes_at         timestamptz not null,
  drop_deadline_at  timestamptz not null,
  cancelled_at      timestamptz,
  cancel_reason     text,
  opened_notified   boolean not null default false,
  reminder_sent     boolean not null default false,
  captured_at       timestamptz,
  closed_processed  boolean not null default false,
  is_test           boolean not null default false,
  created_at        timestamptz not null default now(),
  unique (category_id, kickoff_at)
);
-- A test game is labelled "Test game" in the app and stays open until the organizer closes it.
alter table public.games add column if not exists is_test boolean not null default false;
-- Man of the Match voting for a finished game: null = not started, open, closed, skipped.
alter table public.games add column if not exists motm_state text check (motm_state in ('open','closed','skipped'));
alter table public.games add column if not exists motm_closes_at timestamptz;
alter table public.games add column if not exists motm_reminded boolean not null default false;
create index if not exists games_upcoming on public.games (ends_at, kickoff_at);

create table if not exists public.registrations (
  id                   bigint generated always as identity primary key,
  game_id              bigint not null references public.games (id) on delete cascade,
  user_id              uuid   not null references public.profiles (id) on delete cascade,
  status               text   not null check (status in
                         ('holding','confirmed','waitlisted','offered','dropped','expired','removed','cancelled')),
  sort_at              timestamptz not null default now(),   -- first-come order (organizer can reorder)
  created_at           timestamptz not null default now(),
  hold_expires_at      timestamptz,
  offer_started_at     timestamptz,
  offer_expires_at     timestamptz,
  offer_reminded       boolean not null default false,
  checkout_session_id  text unique,
  checkout_url         text,
  payment_intent_id    text,
  amount_cents         int,
  pay_state            text not null default 'none' check (pay_state in
                         ('none','authorized','captured','released','refunded','refund_pending','manual')),
  paid_at              timestamptz,
  ended_at             timestamptz,
  late_drop_refund     text check (late_drop_refund in ('pending','refunded','forfeited')),
  is_manual            boolean not null default false,
  reserved_by          text check (reserved_by in ('organizer','motm'))  -- spot set aside for this player (they still pay)
);
alter table public.registrations add column if not exists reserved_by text check (reserved_by in ('organizer','motm'));
-- A player can hold only one active place per game.
create unique index if not exists registrations_one_active
  on public.registrations (game_id, user_id)
  where status in ('holding','confirmed','waitlisted','offered');
create index if not exists registrations_game_status on public.registrations (game_id, status, sort_at);

create table if not exists public.payment_events (
  id               bigint generated always as identity primary key,
  registration_id  bigint references public.registrations (id) on delete set null,
  game_id          bigint references public.games (id) on delete set null,
  user_id          uuid references public.profiles (id) on delete set null,
  kind             text not null check (kind in ('authorized','charged','captured','released','refunded')),
  amount_cents     int not null default 0,
  stripe_ref       text,
  created_at       timestamptz not null default now()
);

create table if not exists public.stripe_tasks (
  id               bigint generated always as identity primary key,
  registration_id  bigint not null references public.registrations (id) on delete cascade,
  kind             text not null check (kind in ('expire_session','release_or_refund','capture')),
  reason           text,
  session_id       text,
  status           text not null default 'pending' check (status in ('pending','done','failed')),
  attempts         int not null default 0,
  last_error       text,
  created_at       timestamptz not null default now(),
  done_at          timestamptz
);
-- Set when the task is about a specific payment rather than the one stored on the sign-up.
alter table public.stripe_tasks add column if not exists payment_intent_id text;
-- When to try next. Taking a task moves this ahead, so two runs at the same moment don't do the same work.
alter table public.stripe_tasks add column if not exists next_try_at timestamptz not null default now();
alter table public.stripe_tasks add column if not exists takes int not null default 0;
create index if not exists stripe_tasks_pending on public.stripe_tasks (status, id);

-- 'refund_failed': the player's bank sent the refund back, so the organizer has to pay them another way.
alter table public.registrations add column if not exists stripe_check_at timestamptz;   -- when we began asking Stripe if a run-out hold was paid
alter table public.registrations drop constraint if exists registrations_pay_state_check;
alter table public.registrations add constraint registrations_pay_state_check check (pay_state in
  ('none','authorized','captured','released','refunded','refund_pending','refund_failed','manual'));
alter table public.payment_events drop constraint if exists payment_events_kind_check;
alter table public.payment_events add constraint payment_events_kind_check check (kind in
  ('authorized','charged','captured','released','refunded','refund_failed'));
-- 'card': the hold on their card ran out before it was charged, so they are asked to pay again.
alter table public.registrations drop constraint if exists registrations_reserved_by_check;
alter table public.registrations add constraint registrations_reserved_by_check check (reserved_by in ('organizer','motm','card'));

create table if not exists public.outbox (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null,
  title       text not null,
  body        text not null,
  status      text not null default 'pending' check (status in ('pending','sending','sent','failed')),
  attempts    int not null default 0,
  taken_at    timestamptz,
  sent_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists outbox_pending on public.outbox (status, id);

create table if not exists public.push_subscriptions (
  endpoint    text primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  p256dh      text,
  auth        text,
  created_at  timestamptz not null default now()
);

create table if not exists public.app_secrets (
  key    text primary key,
  value  text not null,
  updated_at timestamptz not null default now()
);

-- Man of the Match votes (one per player per game; can be changed until voting closes) and winners.
create table if not exists public.motm_votes (
  game_id       bigint not null references public.games (id) on delete cascade,
  voter_id      uuid   not null references public.profiles (id) on delete cascade,
  candidate_id  uuid   not null references public.profiles (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (game_id, voter_id)
);
create table if not exists public.motm_winners (
  game_id          bigint not null references public.games (id) on delete cascade,
  user_id          uuid   not null references public.profiles (id) on delete cascade,
  votes            int    not null,
  reserved_game_id bigint references public.games (id) on delete set null,
  created_at       timestamptz not null default now(),
  primary key (game_id, user_id)
);

-- What members would like the app to do. Only organizers can read it.
create table if not exists public.ideas (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  body        text not null check (length(body) between 1 and 500),
  created_at  timestamptz not null default now()
);

-- Invitations: one per mobile number. The organizer sends the personal link from their own phone, so only
-- the person holding that number gets it. Each link lets one person ask to join; the organizer approves them once.
create table if not exists public.invites (
  id          bigint generated always as identity primary key,
  phone       text not null unique,                       -- '+15551234567'
  name        text,
  category_ids text[] not null,                           -- the groups they join
  token       text not null unique,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz,
  expires_at  timestamptz not null,
  accounts    int not null default 0,                     -- accounts started with this link
  wrong_tries int not null default 0,                     -- wrong numbers entered with this link
  used_at     timestamptz,
  used_by     uuid references public.profiles (id) on delete set null
);

-- Proof of what each person agreed to: the exact waiver text, kept apart from the profile so it outlives a deleted account.
create table if not exists public.waiver_acceptances (
  id           bigint generated always as identity primary key,
  user_id      uuid references public.profiles (id) on delete set null,
  full_name    text not null,
  email        text not null,
  version      int  not null,
  waiver_text  text not null,
  accepted_at  timestamptz not null default now(),
  deleted_at   timestamptz                                -- when the person's account was deleted
);
create index if not exists waiver_acceptances_user on public.waiver_acceptances (user_id);
alter table public.profiles add column if not exists waiver_version int;                -- the version they last accepted
alter table public.profiles add column if not exists delete_requested_at timestamptz;   -- being deleted, once their payments are settled

-- Lock every table down: the website never reads tables directly,
-- only through the functions below.
alter table public.settings            enable row level security;
alter table public.categories          enable row level security;
alter table public.profiles            enable row level security;
alter table public.memberships         enable row level security;
alter table public.games               enable row level security;
alter table public.registrations       enable row level security;
alter table public.payment_events      enable row level security;
alter table public.stripe_tasks        enable row level security;
alter table public.outbox              enable row level security;
alter table public.push_subscriptions  enable row level security;
alter table public.app_secrets         enable row level security;
alter table public.motm_votes          enable row level security;
alter table public.motm_winners        enable row level security;
alter table public.ideas               enable row level security;
alter table public.invites             enable row level security;
alter table public.waiver_acceptances  enable row level security;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- ---------------------------------------------------------------------
-- Time helpers (Central Time)
-- ---------------------------------------------------------------------

create or replace function public.tz() returns text
language sql immutable as $$ select 'America/Chicago'::text $$;

create or replace function public.local_ts(d date, t time) returns timestamptz
language sql stable as $$ select (d + t) at time zone public.tz() $$;

create or replace function public.next_local_time(ts timestamptz, t time) returns timestamptz
language plpgsql stable as $$
declare
  d date := (ts at time zone public.tz())::date;
  c timestamptz := public.local_ts(d, t);
begin
  if c <= ts then c := public.local_ts(d + 1, t); end if;
  return c;
end $$;

create or replace function public.in_quiet(ts timestamptz) returns boolean
language plpgsql stable as $$
declare s public.settings; lt time;
begin
  select * into s from public.settings where id = 1;
  if s.quiet_start = s.quiet_end then return false; end if;
  lt := (ts at time zone public.tz())::time;
  if s.quiet_start > s.quiet_end then
    return lt >= s.quiet_start or lt < s.quiet_end;
  end if;
  return lt >= s.quiet_start and lt < s.quiet_end;
end $$;

-- Adds a duration, but the clock is paused during quiet hours (10 PM – 9 AM).
create or replace function public.add_active_time(start timestamptz, dur interval) returns timestamptz
language plpgsql stable as $$
declare
  s public.settings; t timestamptz := start; remaining interval := dur;
  nq timestamptz; avail interval; i int := 0;
begin
  select * into s from public.settings where id = 1;
  if s.quiet_start = s.quiet_end then return start + dur; end if;
  loop
    i := i + 1;
    exit when i > 60;
    if public.in_quiet(t) then t := public.next_local_time(t, s.quiet_end); end if;
    nq := public.next_local_time(t, s.quiet_start);
    avail := nq - t;
    if remaining <= avail then return t + remaining; end if;
    remaining := remaining - avail;
    t := nq;
  end loop;
  return t + remaining;
end $$;

create or replace function public.fmt_time(ts timestamptz) returns text
language sql stable as $$
  select trim(to_char(ts at time zone public.tz(), 'FMHH12:MI AM')) $$;

create or replace function public.fmt_day(ts timestamptz) returns text
language sql stable as $$
  select trim(to_char(ts at time zone public.tz(), 'FMDay, FMMonth FMDD')) $$;

create or replace function public.fmt_money(cents int) returns text
language sql immutable as $$ select '$' || to_char(coalesce(cents,0) / 100.0, 'FM999990.00') $$;

-- ---------------------------------------------------------------------
-- Game helpers
-- ---------------------------------------------------------------------

create or replace function public.game_phase(g public.games) returns text
language sql stable as $$
  select case
    when g.cancelled_at is not null then 'cancelled'
    when now() < g.opens_at  then 'upcoming'
    when now() < g.closes_at then 'open'
    when now() < g.ends_at   then 'closed'
    else 'done' end $$;

create or replace function public.active_count(p_game bigint) returns int
language sql stable as $$
  select count(*)::int from public.registrations
  where game_id = p_game and status in ('holding','confirmed','offered') $$;

create or replace function public.cat_name(p_category text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select name from categories where id = p_category), 'Games') $$;

-- Creates one game in a category on a date, using the category's defaults
-- (sign-ups open on the category's opening weekday before the game, etc.).
create or replace function public.make_game(p_category text, p_date date, p_time time default null)
returns public.games language plpgsql security definer set search_path = public as $$
declare c categories; g games; k timestamptz; dow int; opens timestamptz; dl timestamptz;
begin
  select * into c from categories where id = p_category;
  if not found then raise exception 'Unknown game category.'; end if;
  k := local_ts(p_date, coalesce(p_time, c.kickoff_time));
  dow := extract(dow from p_date)::int;
  opens := local_ts(p_date - ((7 + dow - c.opens_dow) % 7), c.opens_time);
  if opens >= k then opens := opens - interval '7 days'; end if;
  dl := local_ts(p_date - ((7 + dow - c.drop_deadline_dow) % 7), c.drop_deadline_time);
  if dl >= k - make_interval(mins => c.close_minutes_before) then
    dl := k - make_interval(mins => c.close_minutes_before) - interval '1 day';
  end if;
  insert into games (category_id, kickoff_at, ends_at, location, price_cents, max_players,
                     opens_at, closes_at, drop_deadline_at)
  values (p_category, k, k + make_interval(mins => c.duration_minutes), c.location, c.price_cents, c.max_players,
          opens, k - make_interval(mins => c.close_minutes_before), dl)
  on conflict (category_id, kickoff_at) do nothing
  returning * into g;
  if g.id is null then select * into g from games where category_id = p_category and kickoff_at = k; end if;
  return g;
end $$;

-- The next game in a category that hasn't finished yet (null if none scheduled).
create or replace function public.next_game(p_category text) returns public.games
language sql stable security definer set search_path = public as $$
  select * from games where category_id = p_category and ends_at > now() order by kickoff_at limit 1 $$;

create or replace function public.offer_deadline(g public.games, start timestamptz) returns timestamptz
language plpgsql stable as $$
declare s public.settings; d timestamptz;
begin
  select * into s from public.settings where id = 1;
  if g.kickoff_at - start <= make_interval(hours => s.late_window_hours) then
    d := start + make_interval(mins => s.late_offer_minutes);
  else
    d := public.add_active_time(start, make_interval(mins => s.offer_minutes));
  end if;
  return least(d, g.closes_at);
end $$;

create or replace function public.notify(p_user uuid, p_kind text, p_title text, p_body text) returns void
language sql security definer set search_path = public as $$
  insert into outbox (user_id, kind, title, body) values (p_user, p_kind, p_title, p_body) $$;

create or replace function public.notify_admins(p_kind text, p_title text, p_body text) returns void
language sql security definer set search_path = public as $$
  insert into outbox (user_id, kind, title, body)
  select id, p_kind, p_title, p_body from profiles where is_admin $$;

create or replace function public.enqueue_task(p_reg bigint, p_kind text, p_reason text, p_session text default null)
returns void language sql security definer set search_path = public as $$
  insert into stripe_tasks (registration_id, kind, reason, session_id)
  values (p_reg, p_kind, p_reason, p_session) $$;

-- Ends a registration's checkout session if one exists.
create or replace function public.close_session(r public.registrations) returns void
language plpgsql security definer set search_path = public as $$
begin
  if r.checkout_session_id is not null and r.pay_state = 'none' then
    perform enqueue_task(r.id, 'expire_session', 'spot released', r.checkout_session_id);
  end if;
end $$;

-- Gives back the money for a registration (releases the card hold, or refunds).
create or replace function public.give_money_back(r public.registrations, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if r.pay_state in ('authorized','captured') then
    update registrations set pay_state = 'refund_pending' where id = r.id;
    perform enqueue_task(r.id, 'release_or_refund', p_reason);
    return true;
  end if;
  return false;
end $$;

-- Offers open spots to the waitlist, in order. Caller must hold the game lock.
create or replace function public.promote(p_game bigint) returns void
language plpgsql security definer set search_path = public as $$
declare g games; nxt registrations;
begin
  select * into g from games where id = p_game;
  if game_phase(g) <> 'open' then return; end if;
  while active_count(p_game) < g.max_players loop
    -- Skip anyone who can no longer sign up, so the spot isn't tied up by an offer they can't take.
    select * into nxt from registrations w
      where game_id = p_game and status = 'waitlisted'
        and is_member(w.user_id, g.category_id)
        and not exists (select 1 from profiles b where b.id = w.user_id and b.blocked)
      order by sort_at, id limit 1;
    exit when not found;
    update registrations
       set status = 'offered', offer_started_at = now(),
           offer_expires_at = offer_deadline(g, now()), offer_reminded = false,
           checkout_session_id = null, checkout_url = null
     where id = nxt.id
     returning * into nxt;
    perform notify(nxt.user_id, 'spot_offered',
      'A spot opened up for you! ⚽',
      'A spot opened up in ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || '. ' ||
      case when g.price_cents = 0 then 'Open the app and take it' else 'Pay ' || fmt_money(g.price_cents) end ||
      ' by ' || fmt_time(nxt.offer_expires_at) || ' (' || fmt_day(nxt.offer_expires_at) ||
      ') to claim it, or it goes to the next person. (The clock pauses 10 PM – 9 AM.)');
  end loop;
end $$;

-- Someone was blocked, or removed from a group: take them off waitlists and free any spot they haven't paid for.
-- Paid spots stay, because the organizer decides about the refund when removing them from a game.
create or replace function public.release_unpaid(p_user uuid, p_category text default null) returns void
language plpgsql security definer set search_path = public as $$
declare gid bigint; r registrations;
begin
  for gid in select id from games
              where ends_at > now() and cancelled_at is null and (p_category is null or category_id = p_category)
              order by kickoff_at loop
    perform 1 from games where id = gid for update;
    for r in select * from registrations where game_id = gid and user_id = p_user and pay_state = 'none'
               and status in ('holding','waitlisted','offered') for update loop
      update registrations set status = 'removed', ended_at = now() where id = r.id;
      perform close_session(r);
      perform promote(gid);
    end loop;
  end loop;
end $$;

-- Pay-by time for a spot set aside for someone: the usual offer window, starting when sign-ups open
-- (or now, if they're already open). After sign-ups close they get the short game-day window.
create or replace function public.reserve_deadline(g public.games) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare s settings;
begin
  select * into s from settings where id = 1;
  if game_phase(g) = 'closed' then return now() + make_interval(mins => s.late_offer_minutes); end if;
  return offer_deadline(g, greatest(now(), g.opens_at));
end $$;

-- Sets a spot aside for a player (organizer add, or Man of the Match prize). They still have to pay
-- by the deadline; if they don't, the spot goes to the waitlist. Caller must hold the game lock.
create or replace function public.reserve_spot(g public.games, p_user uuid, p_reason text) returns public.registrations
language plpgsql security definer set search_path = public as $$
declare r registrations;
begin
  if g.price_cents = 0 then   -- free game: nothing to pay, so the player is simply in
    insert into registrations (game_id, user_id, status, pay_state, amount_cents, paid_at, reserved_by)
    values (g.id, p_user, 'confirmed', 'manual', 0, now(), p_reason) returning * into r;
    return r;
  end if;
  insert into registrations (game_id, user_id, status, offer_started_at, offer_expires_at, reserved_by)
  values (g.id, p_user, 'offered', now(), reserve_deadline(g), p_reason)
  returning * into r;
  return r;
end $$;

-- ---------------------------------------------------------------------
-- Accounts and memberships
-- ---------------------------------------------------------------------

-- Is this email one of the organizer emails in settings? (comma-separated list)
create or replace function public.is_organizer_email(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select lower(trim(coalesce(p_email, ''))) <> '' and lower(trim(coalesce(p_email, ''))) = any (
    select lower(trim(x)) from settings, unnest(string_to_array(admin_email, ',')) x where id = 1) $$;

-- A phone number in one standard form ('+15551234567'), or null if it isn't one. Ten digits means a US number.
-- Numbers copied from a contact card often carry invisible characters and unusual dashes; those are ignored.
create or replace function public.norm_phone(p_phone text) returns text
language sql immutable as $$
  select case when p ~ '[^0-9+(). \-]' then null
              when d ~ '^[2-9][0-9]{9}$' and p !~ '\+' then '+1' || d
              when d ~ '^1[2-9][0-9]{9}$' then '+' || d
              when p ~ '^\+' and d ~ '^[2-9][0-9]{7,14}$' then '+' || d end
    from (select p, regexp_replace(p, '[^0-9]', '', 'g') as d
            from (select regexp_replace(trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[\u2010-\u2015\u2212]', '-', 'g'),
                                             '[\u00a0\u2000-\u200f\u202a-\u202f\u2060-\u206f\ufeff\t]', ' ', 'g')),
                                       '^\(?(\+[0-9 ]+)\)?\s*(\(0\))?', '\1') as p) x) y $$;

-- A name on one line: line breaks, other control characters and direction marks become spaces.
create or replace function public.clean_name(p_name text) returns text
language sql immutable as $$
  select trim(regexp_replace(coalesce(p_name, ''), '[\u0001-\u0020\u007f-\u00a0\u2028-\u202e\u2066-\u2069]+', ' ', 'g')) $$;

-- Has this person been let in? Organizers have, and so has anyone in a group or waiting for one.
create or replace function public.in_club(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = p_user and is_admin)
      or exists (select 1 from memberships where user_id = p_user and status in ('pending','approved')) $$;

-- Does someone else in the club, or a blocked person, already have this number?
create or replace function public.number_taken(p_phone text, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles x where x.id <> p_user and norm_phone(x.phone) = norm_phone(p_phone) and (x.blocked or in_club(x.id))) $$;

-- 'ok', 'used', 'expired', 'locked' (too many wrong numbers) or 'unknown'.
create or replace function public.invite_state(i public.invites) returns text
language sql stable set search_path = public as $$
  select case when i.id is null then 'unknown' when i.used_at is not null then 'used'
              when i.expires_at <= now() then 'expired' when i.wrong_tries >= 5 then 'locked' else 'ok' end $$;

-- Can this link still start a new account? Each may start three, so a mistyped email isn't fatal.
create or replace function public.invite_open(i public.invites) returns text
language sql stable set search_path = public as $$
  select case when invite_state(i) = 'ok' and i.accounts >= 3 then 'full' else invite_state(i) end $$;

-- What the invitation page shows before signing in. Says nothing about who was invited.
create or replace function public.invite_status(p_token text) returns text
language sql stable security definer set search_path = public as $$
  select invite_open((select i from invites i where i.token = p_token)) $$;

-- The app is invite-only: an account can only be started with an open invitation (or an organizer email).
-- Refusing it here also means strangers can't make the app send emails.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_organizer_email(new.email) then
    update invites i set accounts = accounts + 1
     where i.token = new.raw_user_meta_data->>'invite' and invite_open(i) = 'ok';
    if not found then raise exception 'Midwest FC is invite-only.'; end if;
  end if;
  insert into profiles (id, email, is_admin)
  values (new.id, coalesce(new.email, ''), is_organizer_email(new.email))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- The app only signs people in with an emailed code. Sessions made any other way (a password, or an
-- anonymous account) haven't proven they own the email address, so they are refused.
create or replace function public.session_ok() returns boolean
language plpgsql stable set search_path = public as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if c is null then return true; end if;
  if coalesce(c->>'is_anonymous', 'false') = 'true' then return false; end if;
  return not (jsonb_typeof(c->'amr') = 'array' and jsonb_path_exists(c->'amr', '$[*] ? (@.method == "password" || @ == "password")'));
end $$;

create or replace function public.me() returns public.profiles
language plpgsql security definer set search_path = public as $$
declare p profiles; uid uuid := auth.uid(); em text;
begin
  if uid is null then raise exception 'Please sign in again.'; end if;
  if not session_ok() then raise exception 'Please sign in again with the code we email you.'; end if;
  select * into p from profiles where id = uid;
  if not found then
    select email into em from auth.users where id = uid;
    if not found then raise exception 'Please sign in again.'; end if;      -- their account was deleted
    insert into profiles (id, email, is_admin)
    values (uid, coalesce(em,''), is_organizer_email(em))
    on conflict (id) do nothing;
    select * into p from profiles where id = uid;
  end if;
  return p;
end $$;

create or replace function public.require_admin() returns public.profiles
language plpgsql security definer set search_path = public as $$
declare p profiles := me();
begin
  if not p.is_admin or p.blocked then raise exception 'Only the organizer can do that.'; end if;
  return p;
end $$;

-- Organizers count as members of every category.
create or replace function public.is_member(p_user uuid, p_category text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = p_user and is_admin)
      or exists (select 1 from memberships where user_id = p_user and category_id = p_category and status = 'approved') $$;

create or replace function public.badges_of(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(c.badge order by c.sort), '[]'::jsonb)
         -- Man of the Match winners get a trophy badge ("MOTM", or "MOTM x3" for three wins).
         || coalesce((select jsonb_build_array(case when count(*) = 1 then 'MOTM' else 'MOTM x' || count(*) end)
                        from motm_winners w where w.user_id = p_user having count(*) > 0), '[]'::jsonb)
    from memberships m join categories c on c.id = m.category_id
   where m.user_id = p_user and m.status = 'approved' $$;

-- Ask to join a category. Organizers are told; they approve in the Members screen.
create or replace function public.request_membership(p_category text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); c categories; m memberships;
begin
  if p.blocked then raise exception 'Your account can''t join right now. Please contact the organizer.'; end if;
  if not in_club(p.id) then raise exception 'Midwest FC is invite-only. Please ask the organizer for an invitation.'; end if;
  select * into c from categories where id = p_category and active;
  if not found then raise exception 'That game group isn''t available.'; end if;
  select * into m from memberships where user_id = p.id and category_id = p_category;
  if m.status in ('pending','approved') then return jsonb_build_object('status', m.status); end if;
  insert into memberships (user_id, category_id, status, requested_at, decided_at, decided_by)
  values (p.id, p_category, 'pending', now(), null, null)
  on conflict (user_id, category_id) do update
    set status = 'pending', requested_at = now(), decided_at = null, decided_by = null;
  perform notify_admins('membership_request', 'New member request',
    coalesce(p.full_name, p.email) || ' (' || p.email || ') asked to join ' || c.name ||
    '. Approve or decline in the app under Organizer → Members.');
  return jsonb_build_object('status', 'pending');
end $$;

-- Use an invitation. The person must know the number it was sent to, so a link that gets passed on isn't enough.
-- Without p_token, the invitation the account was started with is used (they may have switched browser).
-- Problems are returned, not raised, so that wrong numbers stay counted. Name and waiver come along, so nobody can
-- use up an invitation without them.
-- The person then waits for the organizer to approve them, once. After that they stay in until an organizer removes them.
drop function if exists public.redeem_invite(text, text, boolean, text);     -- replaced by the one below
create or replace function public.redeem_invite(p_phone text, p_full_name text, p_accept_waiver boolean, p_token text default null,
                                                p_waiver_version int default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); i invites; tok text := p_token; st text; cat text; ph text := norm_phone(p_phone);
        nm text := clean_name(p_full_name);
begin
  if p.blocked then return jsonb_build_object('error', 'Your account can''t join right now. Please contact the organizer.'); end if;
  perform 1 from profiles where id = p.id for update;
  if in_club(p.id) then return jsonb_build_object('ok', true); end if;    -- a double tap, or already a member
  if tok is null then select raw_user_meta_data->>'invite' into tok from auth.users where id = p.id; end if;
  select * into i from invites where token = tok for update;
  st := invite_state(i);
  if st <> 'ok' then
    return jsonb_build_object('state', st, 'error', case st
      when 'used' then 'This invitation has already been used. Ask the organizer for a new one.'
      when 'expired' then 'This invitation has expired. Ask the organizer for a new one.'
      when 'locked' then 'Too many wrong numbers. Ask the organizer for a new invitation.'
      else 'This invitation doesn''t work. Ask the organizer for a new one.' end);
  end if;
  if length(nm) < 2 then return jsonb_build_object('error', 'Please enter your full name.'); end if;
  if length(nm) > 60 then return jsonb_build_object('error', 'That name is too long.'); end if;
  if waiver_problem(p, p_accept_waiver, p_waiver_version) is not null then
    return jsonb_build_object('error', waiver_problem(p, p_accept_waiver, p_waiver_version));
  end if;
  if ph is null then return jsonb_build_object('field', 'phone', 'error', 'Please check your mobile number.'); end if;
  if ph <> i.phone then
    update invites set wrong_tries = wrong_tries + 1 where id = i.id returning * into i;
    if invite_state(i) = 'locked' then
      return jsonb_build_object('state', 'locked', 'error', 'Too many wrong numbers. Ask the organizer for a new invitation.');
    end if;
    return jsonb_build_object('field', 'phone', 'error', 'That isn''t the number this invitation was sent to. ' ||
      (5 - i.wrong_tries) || case when i.wrong_tries = 4 then ' try' else ' tries' end || ' left.' ||
      case when i.phone like '+1%' then '' else ' Start with + and the country code.' end);
  end if;
  if number_taken(ph, p.id) then
    return jsonb_build_object('field', 'phone', 'error', 'A member already has this number. If that''s you, sign out and sign in with the email you joined with.');
  end if;
  delete from invites where used_by = p.id and id <> i.id;                 -- an earlier invitation to another number
  update invites set used_at = now(), used_by = p.id where id = i.id;
  update profiles set phone = i.phone, full_name = nm where id = p.id;
  perform record_waiver(p.id);
  foreach cat in array i.category_ids loop
    insert into memberships (user_id, category_id, status, requested_at, decided_at, decided_by)
    values (p.id, cat, 'pending', now(), null, null)
    on conflict (user_id, category_id) do update
      set status = 'pending', requested_at = now(), decided_at = null, decided_by = null
      where memberships.status <> 'approved';
  end loop;
  perform notify_admins('invite_used', nm || ' wants to join',
    nm || ' (' || p.email || ') used ' || coalesce('the invitation you made for ' || i.name, 'an invitation') || ' and wants to join ' ||
    (select string_agg(name, ' and ' order by sort) from categories where id = any(i.category_ids)) ||
    '. Check their number, then approve or decline them in the app under Organizer → Members.');
  return jsonb_build_object('ok', true);
end $$;

-- The waiver people accept. To change the wording, change the text AND raise the version: everyone is then asked
-- to accept it the next time they open the app. What they accepted before stays in waiver_acceptances.
create or replace function public.current_waiver() returns jsonb
language sql immutable as $$
  select jsonb_build_object('version', 2, 'text',
    'I am 18 or older. I understand that playing soccer involves a risk of injury, including collisions, falls and ' ||
    'serious injury. I am choosing to play voluntarily, I accept these risks, and I am responsible for my own health ' ||
    'and safety. To the extent the law allows, I give up the right to make a claim against Midwest FC, its organizers, ' ||
    'the other players or the place where we play for injuries connected with any Midwest FC game, including warm-up, ' ||
    'even if they are caused by negligence (carelessness).') $$;

-- People who accepted before versions were recorded all saw this wording.
insert into public.waiver_acceptances (user_id, full_name, email, version, waiver_text, accepted_at)
select id, coalesce(full_name, ''), email, 1,
       'I understand that playing soccer involves a risk of injury. I am choosing to play voluntarily, ' ||
       'I am responsible for my own health and safety, and I agree not to hold the organizer or other players ' ||
       'responsible for injuries that happen during the game, to the extent the law allows.', waiver_accepted_at
  from public.profiles where waiver_accepted_at is not null and waiver_version is null;
update public.profiles set waiver_version = 1 where waiver_accepted_at is not null and waiver_version is null;

create or replace function public.waiver_ok(p public.profiles) returns boolean
language sql stable set search_path = public as $$
  select p.waiver_version is not distinct from (current_waiver()->>'version')::int $$;

-- What is wrong with accepting the waiver now, or null. It only counts if they were shown the wording we are about to record.
create or replace function public.waiver_problem(p public.profiles, p_accept boolean, p_version int) returns text
language sql stable set search_path = public as $$
  select case when waiver_ok(p) then null
              when not coalesce(p_accept, false) then 'Please accept the waiver to play.'
              when p_version is distinct from (current_waiver()->>'version')::int
              then 'The waiver has changed. Please refresh the page and read it again.' end $$;

-- Keeps the proof. A double tap records it once.
create or replace function public.record_waiver(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p profiles; w jsonb := current_waiver();
begin
  update profiles set waiver_accepted_at = now(), waiver_version = (w->>'version')::int
   where id = p_user and waiver_version is distinct from (w->>'version')::int returning * into p;
  if found then
    insert into waiver_acceptances (user_id, full_name, email, version, waiver_text)
    values (p.id, p.full_name, p.email, p.waiver_version, w->>'text');
  end if;
end $$;

drop function if exists public.save_profile(text, text, boolean, text[]);   -- replaced by the one below
create or replace function public.save_profile(p_full_name text, p_phone text, p_accept_waiver boolean,
                                               p_request text[] default null, p_waiver_version int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p profiles := me(); cat text; ph text; nm text := clean_name(p_full_name);
begin
  if length(nm) < 2 then raise exception 'Please enter your full name.'; end if;
  if length(nm) > 60 then raise exception 'That name is too long.'; end if;
  if waiver_problem(p, p_accept_waiver, p_waiver_version) is not null then
    raise exception '%', waiver_problem(p, p_accept_waiver, p_waiver_version);
  end if;
  if not in_club(p.id) then raise exception 'Midwest FC is invite-only. Please ask the organizer for an invitation.'; end if;
  -- Someone who joined by invitation keeps the invited number; an organizer can change it.
  ph := case when trim(coalesce(p_phone, '')) = coalesce(p.phone, '') or exists (select 1 from invites where used_by = p.id) then p.phone
             else norm_phone(p_phone) end;
  if ph is null and trim(coalesce(p_phone, '')) <> '' then
    raise exception 'Please check your mobile number.';
  end if;
  -- An invited number is waiting for its owner, so it can't be taken here either.
  if ph is distinct from p.phone and ph is distinct from norm_phone(p.phone)
     and (number_taken(ph, p.id) or exists (select 1 from invites where phone = ph and invite_state(invites) = 'ok')) then
    raise exception 'We couldn''t save that number. Ask the organizer to set it for you.';
  end if;
  update profiles
     set full_name = nm,
         phone = ph
   where id = p.id;
  perform record_waiver(p.id);
  foreach cat in array coalesce(p_request, '{}'::text[]) loop
    perform request_membership(cat);
  end loop;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- What a player sees
-- ---------------------------------------------------------------------

create or replace function public.game_json(g public.games) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', g.id, 'phase', game_phase(g), 'category_id', g.category_id,
    'category', (select name from categories where id = g.category_id),
    'badge', (select badge from categories where id = g.category_id),
    'kickoff_at', g.kickoff_at, 'location', g.location,
    'ends_at', case when g.is_test then g.kickoff_at + make_interval(mins => (select duration_minutes from categories where id = g.category_id))
                    else g.ends_at end,
    'price_cents', g.price_cents, 'max_players', g.max_players,
    'opens_at', g.opens_at, 'closes_at', g.closes_at, 'drop_deadline_at', g.drop_deadline_at,
    'cancel_reason', g.cancel_reason, 'is_test', g.is_test,
    'spots_taken', active_count(g.id),
    'confirmed_count', (select count(*) from registrations where game_id = g.id and status = 'confirmed'),
    'waitlist_count', (select count(*) from registrations where game_id = g.id and status in ('waitlisted','offered')
                         and reserved_by is null)
  ) $$;

-- Everything about one game for one player: the game, their place, the lists.
create or replace function public.game_view(g public.games, p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r registrations; pos int;
begin
  select * into r from registrations
    where game_id = g.id and user_id = p_user
    order by (status in ('holding','confirmed','waitlisted','offered')) desc, id desc limit 1;
  if r.status in ('waitlisted','offered') and r.reserved_by is null then
    select count(*) + 1 into pos from registrations
      where game_id = g.id and status in ('waitlisted','offered') and reserved_by is null
        and (sort_at, id) < (r.sort_at, r.id);
  end if;
  return jsonb_build_object(
    'game', game_json(g),
    'my', case when r.id is null then null else jsonb_build_object(
            'id', r.id, 'status', r.status, 'position', pos, 'pay_state', r.pay_state,
            'hold_expires_at', r.hold_expires_at, 'offer_expires_at', r.offer_expires_at,
            'checkout_url', r.checkout_url, 'late_drop_refund', r.late_drop_refund, 'is_manual', r.is_manual,
            'reserved_by', r.reserved_by) end,
    'confirmed', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(pr.full_name, 'Player'), 'me', pr.id = p_user,
                                                              'badges', badges_of(pr.id))
                                            order by x.sort_at, x.id)
                             from registrations x join profiles pr on pr.id = x.user_id
                            where x.game_id = g.id and x.status = 'confirmed'), '[]'::jsonb),
    'paying_count', (select count(*) from registrations where game_id = g.id and status = 'holding'),
    -- Spots set aside for someone (organizer add / Man of the Match) who hasn't paid yet.
    'reserved', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(pr.full_name, 'Player'), 'me', pr.id = p_user,
                                                             'reason', case when x.reserved_by = 'motm' then 'motm' else 'organizer' end, 'badges', badges_of(pr.id))
                                           order by x.sort_at, x.id)
                            from registrations x join profiles pr on pr.id = x.user_id
                           where x.game_id = g.id and x.status = 'offered' and x.reserved_by is not null), '[]'::jsonb),
    'waitlist', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(pr.full_name, 'Player'), 'me', pr.id = p_user,
                                                             'offered', x.status = 'offered', 'badges', badges_of(pr.id))
                                           order by x.sort_at, x.id)
                            from registrations x join profiles pr on pr.id = x.user_id
                           where x.game_id = g.id and x.status in ('waitlisted','offered') and x.reserved_by is null), '[]'::jsonb));
end $$;

create or replace function public.get_home() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); sections jsonb := '[]'::jsonb; c categories; g games; shown bigint[]; views jsonb;
begin
  for c in select * from categories where active order by sort loop
    continue when not is_member(p.id, c.id);
    g := next_game(c.id);
    -- Show the next game, plus any other game whose sign-ups are already open (e.g. a test game left open).
    select coalesce(array_agg(x.id order by x.kickoff_at), '{}') into shown
      from games x where x.category_id = c.id and x.ends_at > now()
       and (x.id = g.id or game_phase(x) in ('open','closed'));
    select coalesce(jsonb_agg(game_view(x, p.id) order by x.kickoff_at), '[]'::jsonb) into views
      from games x where x.id = any(shown);
    sections := sections || jsonb_build_array(jsonb_build_object(
      'category_id', c.id, 'category', c.name, 'badge', c.badge,
      'view', case when g.id is null then null else game_view(g, p.id) end,
      'views', views,
      'last_motm', last_motm(c.id, p.id),
      'upcoming', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'kickoff_at', x.kickoff_at, 'opens_at', x.opens_at,
                                                               'cancelled', x.cancelled_at is not null) order by x.kickoff_at)
                              from (select * from games where category_id = c.id and ends_at > now()
                                    and not (id = any(shown)) order by kickoff_at limit 12) x), '[]'::jsonb)));
  end loop;
  return jsonb_build_object(
    'server_now', now(),
    'club', (select club_name from settings where id = 1),
    'me', jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name, 'phone', p.phone,
                             'waiver', waiver_ok(p), 'is_admin', p.is_admin, 'blocked', p.blocked,
                             'badges', badges_of(p.id), 'in_club', in_club(p.id),
                             'has_invite', exists (select 1 from auth.users u join invites i on i.token = u.raw_user_meta_data->>'invite'
                                                    where u.id = p.id and invite_state(i) = 'ok'),
                             'phone_locked', exists (select 1 from invites where used_by = p.id)),
    'waiver', case when not waiver_ok(p) then current_waiver() end,
    'memberships', coalesce((select jsonb_agg(jsonb_build_object('category_id', c2.id, 'category', c2.name, 'badge', c2.badge,
                                                                 'status', m.status) order by c2.sort)
                               from categories c2 left join memberships m on m.category_id = c2.id and m.user_id = p.id
                              where c2.active), '[]'::jsonb),
    'pending_requests', case when p.is_admin then (select count(*) from memberships where status = 'pending') else 0 end,
    'motm_ballots', motm_ballots(p.id),
    'sections', sections);
end $$;

create or replace function public.my_history() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me();
begin
  return jsonb_build_object(
    'games', coalesce((select jsonb_agg(jsonb_build_object(
                'kickoff_at', g.kickoff_at, 'category', cat_name(g.category_id), 'location', g.location, 'status', r.status,
                'cancelled', g.cancelled_at is not null, 'pay_state', r.pay_state, 'amount_cents', r.amount_cents)
              order by g.kickoff_at desc, r.id desc)
              from registrations r join games g on g.id = r.game_id
             where r.user_id = p.id and (r.status in ('confirmed','dropped','removed','cancelled') or r.pay_state <> 'none')),
            '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object(
                'created_at', e.created_at, 'kind', e.kind, 'amount_cents', e.amount_cents, 'kickoff_at', g.kickoff_at)
              order by e.id desc)
              from payment_events e left join games g on g.id = e.game_id
             where e.user_id = p.id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- Signing up (called by the website server, which then opens Stripe checkout)
-- ---------------------------------------------------------------------

create or replace function public.pay_info(r public.registrations, g public.games, p public.profiles)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'action', 'pay', 'registration_id', r.id, 'status', r.status, 'game_id', g.id,
    'amount_cents', g.price_cents, 'email', p.email,
    'description', (select club_name from settings where id = 1) || ' ' || cat_name(g.category_id) || ' — ' ||
                   fmt_day(g.kickoff_at) || ', ' || fmt_time(g.kickoff_at) || ' at ' || g.location,
    -- Before the drop deadline we only place a hold on the card, and charge it at the deadline.
    'capture', case when now() < g.drop_deadline_at - interval '5 minutes'
                     and g.drop_deadline_at < now() + interval '6 days' then 'manual' else 'automatic' end,
    'expires_at', case when r.status = 'holding' then r.hold_expires_at else r.offer_expires_at end,
    'checkout_session_id', r.checkout_session_id, 'checkout_url', r.checkout_url) $$;

-- Free games (price $0, e.g. the test game) skip Stripe: the spot is confirmed straight away.
create or replace function public.pay_or_free(r public.registrations, g public.games, p public.profiles)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if g.price_cents > 0 then return pay_info(r, g, p); end if;
  update registrations set status = 'confirmed', pay_state = 'manual', amount_cents = 0, paid_at = now(),
         hold_expires_at = null, offer_expires_at = null
   where id = r.id;
  perform notify(r.user_id, 'payment_confirmed', 'You''re in! ✓',
    'Your spot in ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ' at ' || fmt_time(g.kickoff_at) ||
    ' (' || g.location || ') is confirmed. This game is free.');
  return jsonb_build_object('action', 'confirmed', 'registration_id', r.id);
end $$;

create or replace function public.claim_spot(p_user uuid, p_game bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  g games; s settings; p profiles; r registrations; ph text; pos int;
begin
  select * into g from games where id = p_game for update;      -- one sign-up at a time per game
  if not found then return jsonb_build_object('error', 'That game doesn''t exist anymore.'); end if;
  select * into s from settings where id = 1;
  select * into p from profiles where id = p_user;
  if p.id is null or coalesce(trim(p.full_name), '') = '' or not waiver_ok(p) then
    return jsonb_build_object('error', 'Please finish your profile first.');
  end if;
  if p.blocked then
    return jsonb_build_object('error', 'Your account can''t sign up right now. Please contact the organizer.');
  end if;
  ph := game_phase(g);
  -- A spot already set aside for this player (organizer add / Man of the Match) can be paid for any time
  -- before the game, even before sign-ups open.
  select * into r from registrations
   where game_id = g.id and user_id = p_user and status = 'offered' and reserved_by is not null;
  if found and ph in ('upcoming','open','closed') then return pay_or_free(r, g, p); end if;

  if not is_member(p_user, g.category_id) then
    return jsonb_build_object('error', 'Only approved ' || cat_name(g.category_id) || ' members can sign up.');
  end if;
  if ph <> 'open' then
    return jsonb_build_object('error', case ph
      when 'upcoming'  then 'Sign-ups open ' || fmt_day(g.opens_at) || ' at ' || fmt_time(g.opens_at) || '.'
      when 'cancelled' then 'This game was cancelled.'
      else 'Sign-ups are closed for this game.' end);
  end if;

  select * into r from registrations
   where game_id = g.id and user_id = p_user and status in ('holding','confirmed','waitlisted','offered');
  if found then
    if r.status in ('holding','offered') then return pay_or_free(r, g, p); end if;
    return jsonb_build_object('action', 'none', 'status', r.status);
  end if;

  -- Signing up and dropping out over and over sends an email each time, so there is a limit.
  if (select count(*) from registrations where game_id = g.id and user_id = p_user
        and created_at > now() - interval '1 hour') >= 6 then
    return jsonb_build_object('error', 'You''ve signed up and dropped out several times. Please wait an hour and try again.');
  end if;

  perform promote(g.id);
  if active_count(g.id) < g.max_players then
    insert into registrations (game_id, user_id, status, hold_expires_at)
    values (g.id, p_user, 'holding', now() + make_interval(mins => s.hold_minutes))
    returning * into r;
    return pay_or_free(r, g, p);
  end if;

  insert into registrations (game_id, user_id, status)
  values (g.id, p_user, 'waitlisted') returning * into r;
  select count(*) into pos from registrations where game_id = g.id and status in ('waitlisted','offered') and reserved_by is null;
  return jsonb_build_object('action', 'waitlisted', 'registration_id', r.id, 'position', pos);
end $$;

create or replace function public.attach_checkout(p_reg bigint, p_session text, p_url text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  -- One at a time (same order as everywhere else: game, then sign-up), so two devices can't trip over each other.
  perform 1 from games where id = (select game_id from registrations where id = p_reg) for update;
  perform 1 from registrations where id = p_reg for update;
  -- A newer payment page replaces the old one; close the old one so nobody can pay on both.
  insert into stripe_tasks (registration_id, kind, reason, session_id)
  select id, 'expire_session', 'replaced by a newer payment page', checkout_session_id from registrations
   where id = p_reg and status in ('holding','offered') and pay_state = 'none' and checkout_session_id <> p_session
     and coalesce(hold_expires_at, offer_expires_at) >= now();
  update registrations set checkout_session_id = p_session, checkout_url = p_url
   where id = p_reg and status in ('holding','offered') and pay_state = 'none'
     and coalesce(hold_expires_at, offer_expires_at) >= now();   -- time ran out: no new payment page
  return found;
end $$;

-- Stripe says the player finished paying.
create or replace function public.payment_completed(p_session text, p_reg bigint, p_pi text, p_amount int, p_captured boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r registrations; g games; d registrations;
begin
  select * into r from registrations where checkout_session_id = p_session;
  if not found then select * into r from registrations where id = p_reg; end if;
  if not found then
    -- Nobody to give a spot to, and no record to refund from: a person has to look.
    if not exists (select 1 from outbox where kind = 'admin_alert' and body like '%' || p_pi || '%') then
      perform notify_admins('admin_alert', 'A payment doesn''t match any sign-up',
        fmt_money(p_amount) || ' was paid, but the app has no sign-up for it. Look up ' || p_pi || ' in Stripe and refund it there.');
    end if;
    return jsonb_build_object('result', 'unknown');
  end if;
  select * into g from games where id = r.game_id for update;
  select * into r from registrations where id = r.id for update;

  if r.payment_intent_id = p_pi
     or exists (select 1 from stripe_tasks where registration_id = r.id and payment_intent_id = p_pi) then
    return jsonb_build_object('result', 'already');
  end if;

  -- A second payment for a sign-up that already has one: return the extra money and leave the first alone.
  if r.payment_intent_id is not null then
    insert into stripe_tasks (registration_id, kind, reason, payment_intent_id)
    values (r.id, 'release_or_refund', 'duplicate payment', p_pi);
    insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
    values (r.id, g.id, r.user_id, case when p_captured then 'charged' else 'authorized' end, p_amount, p_pi);
    return jsonb_build_object('result', 'duplicate');
  end if;

  if r.status in ('holding','offered') and r.pay_state = 'none' then
    -- Paid on an older page: close the newer one, or find out that they paid there too.
    if r.checkout_session_id <> p_session then
      perform enqueue_task(r.id, 'expire_session', 'paid on another page', r.checkout_session_id);
    end if;
    update registrations
       set status = 'confirmed', payment_intent_id = p_pi, amount_cents = p_amount,
           pay_state = case when p_captured then 'captured' else 'authorized' end,
           paid_at = now(), hold_expires_at = null, offer_expires_at = null,
           checkout_session_id = coalesce(checkout_session_id, p_session)
     where id = r.id;
    insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
    values (r.id, g.id, r.user_id, case when p_captured then 'charged' else 'authorized' end, p_amount, p_pi);
    perform notify(r.user_id, 'payment_confirmed', 'You''re in! ✓',
      'Your spot in ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ' at ' || fmt_time(g.kickoff_at) ||
      ' (' || g.location || ') is confirmed. ' || case when p_captured then fmt_money(p_amount) || ' was charged.'
        when now() >= g.drop_deadline_at then 'Your card is being charged ' || fmt_money(p_amount) || '.'
        else 'Your card is on hold for ' || fmt_money(p_amount) || ' and will be charged ' ||
             fmt_day(g.drop_deadline_at) || ' at ' || fmt_time(g.drop_deadline_at) || '. Drop before then for free.' end);

    -- The payment page was opened before the drop deadline but finished after it: charge the card now.
    if not p_captured and now() >= g.drop_deadline_at then
      perform enqueue_task(r.id, 'capture', 'paid after drop deadline');
    end if;

    -- Someone who dropped after the deadline gets refunded now that their spot was filled.
    select * into d from registrations
     where game_id = g.id and status = 'dropped' and late_drop_refund in ('pending','forfeited')
       -- Only a sign-up that began after the drop can have taken that spot.
       and ended_at <= coalesce(r.offer_started_at, r.created_at)
       and r.reserved_by is distinct from 'card'   -- paying again for their own spot
     -- Latest first: someone offered an earlier spot can only be matched with an earlier drop, so leave those for them.
     order by ended_at desc, id desc limit 1 for update;
    if found then
      update registrations set late_drop_refund = 'refunded' where id = d.id;
      perform give_money_back(d, 'spot was filled');
    end if;
    return jsonb_build_object('result', 'confirmed');
  end if;

  -- Paid too late (their hold or offer already ran out): give the money back.
  update registrations set payment_intent_id = p_pi, amount_cents = p_amount,
         pay_state = case when p_captured then 'captured' else 'authorized' end
   where id = r.id returning * into r;
  insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
  values (r.id, g.id, r.user_id, case when p_captured then 'charged' else 'authorized' end, p_amount, p_pi);
  perform give_money_back(r, 'late payment');
  perform notify(r.user_id, 'late_payment', 'Payment returned',
    'Your payment came in after your time ran out, so the spot went to someone else. ' ||
    'Your ' || fmt_money(p_amount) || ' is being returned to your card automatically.');
  return jsonb_build_object('result', 'refunding');
end $$;

-- Stripe says a checkout page timed out.
create or replace function public.checkout_expired(p_session text) returns void
language plpgsql security definer set search_path = public as $$
declare r registrations; g games;
begin
  select * into r from registrations where checkout_session_id = p_session;
  if not found then return; end if;
  select * into g from games where id = r.game_id for update;
  select * into r from registrations where id = r.id for update;
  if r.pay_state <> 'none' then return; end if;
  -- An older page of theirs isn't closed yet and may have been paid, so the every-minute job releases the spot after that.
  if r.status = 'holding' and not exists (select 1 from stripe_tasks where registration_id = r.id and kind = 'expire_session' and status = 'pending') then
    update registrations set status = 'expired', ended_at = now() where id = r.id;
    perform promote(g.id);
  elsif r.status in ('holding','offered') then
    update registrations set checkout_session_id = null, checkout_url = null where id = r.id;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Dropping out
-- ---------------------------------------------------------------------

create or replace function public.drop_out(p_game bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); g games; r registrations; msg text; ph text;
begin
  select * into g from games where id = p_game for update;
  if not found then return jsonb_build_object('message', 'That game doesn''t exist anymore.'); end if;
  select * into r from registrations
   where game_id = g.id and user_id = p.id and status in ('holding','confirmed','waitlisted','offered') for update;
  if not found then return jsonb_build_object('message', 'You''re not signed up for this game.'); end if;
  ph := game_phase(g);
  if ph = 'done' then return jsonb_build_object('message', 'This game is already over.'); end if;

  if r.status in ('holding','waitlisted','offered') then
    update registrations set status = case when r.status = 'holding' then 'cancelled' else 'dropped' end,
                             ended_at = now() where id = r.id;
    perform close_session(r);
    perform promote(g.id);
    return jsonb_build_object('message', case r.status when 'waitlisted' then 'You left the waitlist.'
                                         else 'Your spot was released.' end);
  end if;

  -- Confirmed player
  if now() < g.drop_deadline_at then
    update registrations set status = 'dropped', ended_at = now() where id = r.id returning * into r;
    if give_money_back(r, 'dropped before deadline') then
      msg := 'You''re out. Your ' || fmt_money(r.amount_cents) || ' is being returned to your card.';
    else
      msg := 'You''re out.';
    end if;
  elsif ph = 'open' then
    update registrations set status = 'dropped', ended_at = now(),
           late_drop_refund = case when r.pay_state in ('authorized','captured') then 'pending' end
     where id = r.id;
    if r.pay_state = 'authorized' then perform enqueue_task(r.id, 'capture', 'late drop'); end if;
    msg := 'You''re out. It''s past the drop deadline, so you''ll only be refunded if someone takes your spot.';
  else
    update registrations set status = 'dropped', ended_at = now(),
           late_drop_refund = case when r.pay_state in ('authorized','captured') then 'forfeited' end
     where id = r.id;
    if r.pay_state = 'authorized' then perform enqueue_task(r.id, 'capture', 'late drop'); end if;
    msg := 'You''re out. Sign-ups are closed, so there''s no refund.';
  end if;
  perform promote(g.id);
  perform notify_admins('admin_drop', 'Player dropped',
    coalesce(p.full_name, p.email) || ' dropped out of ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || '.');
  return jsonb_build_object('message', msg);
end $$;

-- ---------------------------------------------------------------------
-- Scheduled work (runs every minute)
-- ---------------------------------------------------------------------

-- A payment can go through without Stripe's message reaching us. So before a run-out hold or offer is released, the
-- server asks Stripe about its payment page. It calls expiring_sessions, asks, then calls session_closed for the unpaid
-- ones. If Stripe can't be reached the spot is kept for up to 45 minutes.
create or replace function public.being_checked(r public.registrations) returns boolean
language sql stable security definer set search_path = public as $$
  select (r.checkout_session_id is not null
          or exists (select 1 from stripe_tasks t where t.registration_id = r.id and t.kind = 'expire_session' and t.status = 'pending'))
     and case when r.stripe_check_at is not null then r.stripe_check_at > now() - interval '45 minutes'
              -- Not asked yet. The server says when it will ask, so that nothing is released before it has.
              else coalesce(current_setting('app.ask_first', true), '') = 'on'
                   and coalesce(r.hold_expires_at, r.offer_expires_at) > now() - interval '45 minutes' end $$;

create or replace function public.expiring_sessions(p_limit int default 5) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update registrations r set stripe_check_at = now() from games g
   where g.id = r.game_id and r.status in ('holding','offered') and r.pay_state = 'none' and r.checkout_session_id is not null
     and r.stripe_check_at is null
     and (r.hold_expires_at < now() or r.offer_expires_at < now()
          or (not g.closed_processed and game_phase(g) in ('closed','done')));
  return (select coalesce(jsonb_agg(x.checkout_session_id), '[]'::jsonb) from
           (select checkout_session_id from registrations r where status in ('holding','offered') and pay_state = 'none'
               and checkout_session_id is not null and being_checked(r) order by stripe_check_at, id limit p_limit) x);
end $$;

create or replace function public.session_closed(p_session text) returns void
language sql security definer set search_path = public as $$
  update registrations set stripe_check_at = null, checkout_session_id = null, checkout_url = null
   where checkout_session_id = p_session and pay_state = 'none' and status in ('holding','offered')
     -- An older page of theirs may have been paid: wait until that one is closed too.
     and not exists (select 1 from stripe_tasks t where t.registration_id = registrations.id and t.kind = 'expire_session' and t.status = 'pending') $$;

create or replace function public.webhook_seen() returns void
language sql security definer set search_path = public as $$ update settings set last_webhook_at = now() where id = 1 $$;

-- Ends a hold or an offer whose time ran out, and tells the player. Caller must hold the game lock.
create or replace function public.release_expired(r public.registrations, g public.games) returns void
language plpgsql security definer set search_path = public as $$
begin
  update registrations set status = 'expired', ended_at = now() where id = r.id;
  perform close_session(r);
  if r.status = 'holding' then return; end if;
  if r.reserved_by is not null then
    perform notify(r.user_id, 'offer_expired', 'Your saved spot was released',
      'The spot saved for you in ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) ||
      ' wasn''t paid in time, so it went to the next person. You can still sign up in the app if there''s room.');
    perform notify_admins('admin_reserved_expired', 'Saved spot not paid',
      (select coalesce(full_name, email) from profiles where id = r.user_id) || ' didn''t pay for their saved spot in ' ||
      cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ', so it was released.');
  else
    perform notify(r.user_id, 'offer_expired', 'Your offer expired',
      'Time ran out on the spot you were offered, so it moved to the next person. You can join the waitlist again in the app.');
  end if;
end $$;

create or replace function public.tick_game(p_game bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare g games; r registrations; ph text; n_hold int := 0; n_offer int := 0;
begin
  select * into g from games where id = p_game for update;
  ph := game_phase(g);

  -- Sign-ups just opened: tell the members of this category.
  if ph = 'open' and not g.opened_notified then
    insert into outbox (user_id, kind, title, body)
    select pr.id, 'signups_open', cat_name(g.category_id) || ': sign-ups are open ⚽',
           'Sign-ups for ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ' at ' || fmt_time(g.kickoff_at) ||
           ' (' || g.location || ') are open. ' || g.max_players || ' spots, first come first served.'
      from profiles pr
     where not pr.blocked and pr.full_name is not null and is_member(pr.id, g.category_id);
    update games set opened_notified = true where id = g.id;
  end if;

  -- Holds and offers that ran out, except those the server is still asking Stripe about (see expiring_sessions).
  for r in select * from registrations where game_id = g.id and pay_state = 'none' and not being_checked(registrations)
             and ((status = 'holding' and hold_expires_at < now()) or (status = 'offered' and offer_expires_at < now())) for update loop
    if r.status = 'holding' then n_hold := n_hold + 1; else n_offer := n_offer + 1; end if;
    perform release_expired(r, g);
  end loop;

  -- Offers about to run out.
  for r in select * from registrations where game_id = g.id and status = 'offered' and not offer_reminded
             and offer_expires_at - now() <=
                 case when offer_expires_at - offer_started_at >= interval '60 minutes'
                      then interval '30 minutes' else interval '10 minutes' end loop
    update registrations set offer_reminded = true where id = r.id;
    perform notify(r.user_id, 'offer_expiring', 'Your spot offer is about to expire ⏳',
      'Pay by ' || fmt_time(r.offer_expires_at) || ' to keep your spot for ' || fmt_day(g.kickoff_at) || '.');
  end loop;

  perform promote(g.id);

  -- Drop deadline reached: charge the cards that were on hold.
  if now() >= g.drop_deadline_at and g.captured_at is null and g.cancelled_at is null then
    insert into stripe_tasks (registration_id, kind, reason)
    select id, 'capture', 'drop deadline' from registrations
     where game_id = g.id and pay_state = 'authorized'
       and (status = 'confirmed' or late_drop_refund in ('pending','forfeited'))
       and not exists (select 1 from stripe_tasks t where t.registration_id = registrations.id
                        and t.kind = 'capture' and t.status = 'pending');
    update games set captured_at = now() where id = g.id;
  end if;

  -- Game-day reminder.
  if ph in ('open','closed') and not g.reminder_sent
     and (now() at time zone tz())::date = (g.kickoff_at at time zone tz())::date
     and (now() at time zone tz())::time >= (select reminder_time from settings where id = 1) then
    insert into outbox (user_id, kind, title, body)
    select user_id, 'game_reminder', 'Game today ⚽',
           'See you at ' || g.location || ' today at ' || fmt_time(g.kickoff_at) || '!'
      from registrations where game_id = g.id and status = 'confirmed';
    update games set reminder_sent = true where id = g.id;
  end if;

  -- Sign-ups closed.
  if ph in ('closed','done') and not g.closed_processed then
    for r in select * from registrations where game_id = g.id and status in ('holding','offered') and pay_state = 'none' for update loop
      if being_checked(r) then   -- the step above releases it once Stripe has answered
        update registrations set hold_expires_at = least(hold_expires_at, now() - interval '1 second'),
                                 offer_expires_at = least(offer_expires_at, now() - interval '1 second') where id = r.id;
      else
        update registrations set status = 'expired', ended_at = now() where id = r.id;
        perform close_session(r);
      end if;
    end loop;
    update registrations set late_drop_refund = 'forfeited'
     where game_id = g.id and late_drop_refund = 'pending';
    insert into stripe_tasks (registration_id, kind, reason)
    select id, 'capture', 'sign-ups closed' from registrations
     where game_id = g.id and pay_state = 'authorized'
       and (status = 'confirmed' or late_drop_refund in ('pending','forfeited'))
       and not exists (select 1 from stripe_tasks t where t.registration_id = registrations.id
                        and t.kind = 'capture' and t.status = 'pending');
    update games set closed_processed = true where id = g.id;
  end if;

  return jsonb_build_object('game', g.id, 'phase', ph, 'expired_holds', n_hold, 'expired_offers', n_offer);
end $$;

-- Every game that is open, or recently closed and not yet wrapped up.
-- ---------------------------------------------------------------------
-- Man of the Match
-- After a game, the players who played vote (not for themselves) until the category's closing time
-- (default the following Monday 10 AM). The winner (ties: all tied players) gets the MOTM badge and a
-- spot saved in the next game of that category, which they still pay for.
-- ---------------------------------------------------------------------

create or replace function public.played(p_game bigint, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from registrations where game_id = p_game and user_id = p_user and status = 'confirmed') $$;

-- First time on the given weekday/time (Central) after ts.
create or replace function public.next_weekday_time(ts timestamptz, p_dow int, t time) returns timestamptz
language plpgsql stable as $$
declare d date := (ts at time zone public.tz())::date; c timestamptz;
begin
  d := d + ((7 + p_dow - extract(dow from d)::int) % 7);
  c := public.local_ts(d, t);
  if c <= ts then c := public.local_ts(d + 7, t); end if;
  return c;
end $$;

create or replace function public.motm_close(p_game bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare g games; ng games; top int; w record; names text; r registrations; msg text;
begin
  select * into g from games where id = p_game for update;
  if g.motm_state is distinct from 'open' then return jsonb_build_object('game', g.id, 'motm', 'not open'); end if;

  select max(n) into top from (select count(*) n from motm_votes where game_id = g.id group by candidate_id) t;
  update games set motm_state = 'closed' where id = g.id;
  if top is null then
    insert into outbox (user_id, kind, title, body)
    select x.user_id, 'motm_result', 'Man of the Match',
           'No Man of the Match votes were cast for ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || '.'
      from registrations x where x.game_id = g.id and x.status = 'confirmed';
    return jsonb_build_object('game', g.id, 'motm', 'no votes');
  end if;

  insert into motm_winners (game_id, user_id, votes)
  select g.id, candidate_id, count(*) from motm_votes where game_id = g.id
   group by candidate_id having count(*) = top;
  select string_agg(coalesce(pr.full_name, 'Player'), ' & ' order by pr.full_name) into names
    from motm_winners mw join profiles pr on pr.id = mw.user_id where mw.game_id = g.id;

  -- Next game in this category gets a spot saved for each winner.
  select * into ng from games
   where category_id = g.category_id and kickoff_at > g.kickoff_at and cancelled_at is null and not is_test
     and game_phase(games) in ('upcoming','open')
   order by kickoff_at limit 1 for update;

  for w in select mw.user_id, mw.votes, pr.blocked from motm_winners mw join profiles pr on pr.id = mw.user_id
            where mw.game_id = g.id loop
    msg := 'Congrats — you were voted Man of the Match for ' || cat_name(g.category_id) || ' on ' ||
           fmt_day(g.kickoff_at) || ' (' || w.votes || ' vote' || case when w.votes = 1 then '' else 's' end || ')! ';
    if g.is_test then
      msg := msg || 'This was a test game, so no spot was saved in a real game.';
    elsif ng.id is null then
      msg := msg || 'There''s no next game scheduled yet, so no spot could be saved.';
    elsif exists (select 1 from registrations where game_id = ng.id and user_id = w.user_id
                   and status in ('holding','confirmed','waitlisted','offered')) then
      msg := msg || 'You''re already on the list for ' || fmt_day(ng.kickoff_at) || '.';
    elsif w.blocked or not is_member(w.user_id, ng.category_id) then
      msg := msg || 'Contact the organizer about your spot for the next game.';
    elsif active_count(ng.id) >= ng.max_players then
      msg := msg || 'The next game (' || fmt_day(ng.kickoff_at) || ') is already full, so you''ll need to join the waitlist.';
    else
      r := reserve_spot(ng, w.user_id, 'motm');
      update motm_winners set reserved_game_id = ng.id where game_id = g.id and user_id = w.user_id;
      msg := msg || 'Your spot for ' || fmt_day(ng.kickoff_at) || ' at ' || fmt_time(ng.kickoff_at) ||
             ' is saved. Open the app and pay ' || fmt_money(ng.price_cents) || ' by ' ||
             fmt_day(r.offer_expires_at) || ' at ' || fmt_time(r.offer_expires_at) || ' to keep it.';
    end if;
    perform notify(w.user_id, 'motm_won', '🏆 You''re Man of the Match!', msg);
  end loop;

  -- Everyone else who played, plus organizers, hears who won.
  insert into outbox (user_id, kind, title, body)
  select pr.id, 'motm_result', '🏆 Man of the Match: ' || names,
         names || ' won Man of the Match for ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || '. See all winners in the app.'
    from profiles pr
   where pr.id not in (select user_id from motm_winners where game_id = g.id)
     and (pr.is_admin or played(g.id, pr.id));
  return jsonb_build_object('game', g.id, 'motm', names);
end $$;

-- Opens voting after games finish, reminds people who haven't voted, and closes voting on time.
create or replace function public.tick_motm() returns jsonb
language plpgsql security definer set search_path = public as $$
declare g games; c categories; n int; out jsonb := '[]'::jsonb;
begin
  for g in select * from games
            where motm_state is null and not is_test and cancelled_at is null
              and ends_at <= now() and ends_at > now() - interval '3 days'
            order by kickoff_at for update loop
    select * into c from categories where id = g.category_id;
    select count(*) into n from registrations where game_id = g.id and status = 'confirmed';
    if not c.motm_enabled or n < 2 then
      update games set motm_state = 'skipped' where id = g.id;
      continue;
    end if;
    update games set motm_state = 'open',
                     motm_closes_at = next_weekday_time(g.ends_at, c.motm_close_dow, c.motm_close_time)
     where id = g.id returning * into g;
    insert into outbox (user_id, kind, title, body)
    select x.user_id, 'motm_vote', 'Vote for Man of the Match ⭐',
           'Thanks for playing ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) ||
           '! Open the app to vote for your Man of the Match by ' || fmt_day(g.motm_closes_at) || ' at ' ||
           fmt_time(g.motm_closes_at) || '. The winner gets a spot saved in the next game.'
      from registrations x where x.game_id = g.id and x.status = 'confirmed';
    out := out || jsonb_build_array(jsonb_build_object('game', g.id, 'motm', 'voting opened'));
  end loop;

  -- Reminder a day before voting closes (at least 12 hours after the game) to those who haven't voted.
  for g in select * from games
            where motm_state = 'open' and not motm_reminded and now() < motm_closes_at
              and now() >= motm_closes_at - interval '24 hours' and now() >= ends_at + interval '12 hours'
            for update loop
    insert into outbox (user_id, kind, title, body)
    select x.user_id, 'motm_reminder', 'Last call: vote for Man of the Match ⭐',
           'Voting for ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ' closes ' ||
           fmt_day(g.motm_closes_at) || ' at ' || fmt_time(g.motm_closes_at) || '. Open the app to cast your vote.'
      from registrations x
     where x.game_id = g.id and x.status = 'confirmed'
       and not exists (select 1 from motm_votes v where v.game_id = g.id and v.voter_id = x.user_id);
    update games set motm_reminded = true where id = g.id;
  end loop;

  for g in select * from games where motm_state = 'open' and now() >= motm_closes_at order by kickoff_at loop
    out := out || jsonb_build_array(motm_close(g.id));
  end loop;
  return out;
end $$;

-- A player who played casts (or changes) their vote.
create or replace function public.motm_vote(p_game bigint, p_candidate uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); g games;
begin
  select * into g from games where id = p_game;
  if not found or g.motm_state is distinct from 'open' or now() >= g.motm_closes_at then
    raise exception 'Voting for this game is closed.';
  end if;
  if not played(g.id, p.id) then raise exception 'Only players who played this game can vote.'; end if;
  if p_candidate = p.id then raise exception 'You can''t vote for yourself.'; end if;
  if not played(g.id, p_candidate) then raise exception 'You can only vote for someone who played.'; end if;
  insert into motm_votes (game_id, voter_id, candidate_id) values (g.id, p.id, p_candidate)
  on conflict (game_id, voter_id) do update set candidate_id = excluded.candidate_id, created_at = now();
  return jsonb_build_object('ok', true, 'name', (select full_name from profiles where id = p_candidate));
end $$;

-- Open ballots for the signed-in player.
create or replace function public.motm_ballots(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'game_id', g.id, 'category', cat_name(g.category_id),
           'badge', (select badge from categories where id = g.category_id),
           'kickoff_at', g.kickoff_at, 'closes_at', g.motm_closes_at,
           'my_vote', (select candidate_id from motm_votes v where v.game_id = g.id and v.voter_id = p_user),
           'candidates', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'name', coalesce(pr.full_name, 'Player'),
                                                                       'badges', badges_of(pr.id)) order by pr.full_name), '[]'::jsonb)
                            from registrations x join profiles pr on pr.id = x.user_id
                           where x.game_id = g.id and x.status = 'confirmed' and x.user_id <> p_user))
         order by g.kickoff_at), '[]'::jsonb)
    from games g
   where g.motm_state = 'open' and now() < g.motm_closes_at and played(g.id, p_user) $$;

-- Most recent Man of the Match result in a category.
create or replace function public.last_motm(p_category text, p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('game_id', g.id, 'kickoff_at', g.kickoff_at,
           'winners', (select jsonb_agg(jsonb_build_object('name', coalesce(pr.full_name, 'Player'), 'votes', mw.votes,
                                                           'me', pr.id = p_user) order by pr.full_name)
                         from motm_winners mw join profiles pr on pr.id = mw.user_id where mw.game_id = g.id))
    from games g
   where g.category_id = p_category and g.motm_state = 'closed'
     and exists (select 1 from motm_winners mw where mw.game_id = g.id)
   order by g.kickoff_at desc limit 1 $$;

-- All past winners (for the categories the player belongs to) and a leaderboard.
create or replace function public.motm_history() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); cats text[];
begin
  select array_agg(id) into cats from categories c where is_member(p.id, c.id);
  if cats is null then raise exception 'Only members can see Man of the Match results.'; end if;
  return jsonb_build_object(
    'results', coalesce((select jsonb_agg(jsonb_build_object(
                  'game_id', g.id, 'category', cat_name(g.category_id),
                  'badge', (select badge from categories where id = g.category_id), 'kickoff_at', g.kickoff_at,
                  'total_votes', (select count(*) from motm_votes v where v.game_id = g.id),
                  'winners', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(pr.full_name, 'Player'), 'votes', mw.votes,
                                                                           'me', pr.id = p.id) order by pr.full_name)
                                         from motm_winners mw join profiles pr on pr.id = mw.user_id where mw.game_id = g.id), '[]'::jsonb))
                order by g.kickoff_at desc)
                from games g where g.motm_state = 'closed' and g.category_id = any(cats)), '[]'::jsonb),
    'leaders', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'wins', t.wins, 'me', t.id = p.id, 'badges', badges_of(t.id))
                                          order by t.wins desc, t.name)
                from (select pr.id, coalesce(pr.full_name, 'Player') as name, count(*) as wins
                        from motm_winners mw join profiles pr on pr.id = mw.user_id join games g on g.id = mw.game_id
                       where g.category_id = any(cats) group by pr.id, pr.full_name) t), '[]'::jsonb),
    'open', (select coalesce(jsonb_agg(jsonb_build_object('category', cat_name(g.category_id), 'kickoff_at', g.kickoff_at,
                                                          'closes_at', g.motm_closes_at) order by g.kickoff_at), '[]'::jsonb)
               from games g where g.motm_state = 'open' and g.category_id = any(cats)));
end $$;

-- p_ask_first: the server asks Stripe about payment pages (expiring_sessions), so don't release a spot it hasn't asked about.
drop function if exists public.tick_db();
create or replace function public.tick_db(p_ask_first boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare gid bigint; out jsonb := '[]'::jsonb; err text;
begin
  perform set_config('app.ask_first', case when p_ask_first then 'on' else '' end, true);
  for gid in select id from games
              where now() >= opens_at - interval '1 minute' and cancelled_at is null
                and (ends_at > now() or not closed_processed
                     or exists (select 1 from registrations r where r.game_id = games.id and r.status in ('holding','offered')))
              order by kickoff_at loop
    -- A problem with one game must not stop the others.
    begin
      out := out || jsonb_build_array(tick_game(gid));
    exception when others then
      err := concat_ws('; ', err, 'game ' || gid || ': ' || sqlerrm);
      out := out || jsonb_build_array(jsonb_build_object('game', gid, 'error', sqlerrm));
    end;
  end loop;
  begin
    out := out || tick_motm();
  exception when others then
    err := concat_ws('; ', err, 'Man of the Match: ' || sqlerrm);
    out := out || jsonb_build_array(jsonb_build_object('motm_error', sqlerrm));
  end;
  begin
    err := nullif(concat_ws('; ', err, 'Deleting a person: ' || finish_deletions()), '');
  exception when others then
    err := concat_ws('; ', err, 'Deleting a person: ' || sqlerrm);
  end;
  begin
    perform tidy();
  exception when others then
    err := concat_ws('; ', err, 'Clean-up: ' || sqlerrm);
  end;
  update settings set last_tick_at = now(), last_tick_error = left(err, 500) where id = 1;
  return out;
end $$;

-- Is the app keeping up with its work? Used by the status page. Counts only, no names or amounts.
create or replace function public.health_report() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'last_run_seconds', (select extract(epoch from now() - last_tick_at)::int from settings where id = 1),
    'last_run_ok', (select last_tick_error is null from settings where id = 1),
    'failed_payments', (select count(*) from stripe_tasks where status = 'failed' or (status = 'pending' and attempts >= 5)),
    'waiting_payments', (select count(*) from stripe_tasks where status = 'pending'
                           and (next_try_at < now() - interval '30 minutes' or (attempts = 0 and created_at < now() - interval '30 minutes'))),
    -- A payment was recorded but Stripe's message about it never came: its messages aren't reaching us.
    'webhook_ok', not exists (select 1 from payment_events e, settings s where s.id = 1 and e.kind in ('authorized','charged')
                    and e.created_at between now() - interval '7 days' and now() - interval '15 minutes'
                    and e.created_at > s.last_webhook_at + interval '15 minutes'),
    'failed_messages', (select count(*) from outbox where status = 'failed' and created_at > now() - interval '7 days'),
    'waiting_messages', (select count(*) from outbox where status in ('pending','sending') and created_at < now() - interval '30 minutes')
  ) $$;

-- Work for the server to do with Stripe.
create or replace function public.take_tasks(p_limit int default 8) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ids bigint[]; stuck stripe_tasks;
begin
  select array_agg(id) into ids from (
    select id from stripe_tasks where status = 'pending' and next_try_at <= now()
     order by next_try_at, id limit p_limit for update skip locked) x;
  if ids is null then return '[]'::jsonb; end if;
  update stripe_tasks set next_try_at = now() + interval '2 minutes', takes = takes + 1 where id = any(ids);
  -- Started 10 times without ever finishing or failing: something stops the server each time.
  for stuck in select * from stripe_tasks where id = any(ids) and takes = 10 and attempts = 0 loop
    perform notify_admins('admin_alert', 'Payment problem needs a look',
      'Payment work #' || stuck.id || ' has been started 10 times and never finished. The app keeps trying. Check that player''s payment in Stripe.');
  end loop;
  return (select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'kind', t.kind, 'reason', t.reason, 'attempts', t.attempts,
           'session_id', coalesce(t.session_id, r.checkout_session_id),
           'payment_intent_id', coalesce(t.payment_intent_id, r.payment_intent_id), 'registration_id', r.id,
           'amount_cents', r.amount_cents, 'pay_state', r.pay_state) order by t.id), '[]'::jsonb)
    from stripe_tasks t join registrations r on r.id = t.registration_id where t.id = any(ids));
end $$;

-- p_result: 'released' | 'refunded' | 'captured' | 'expired' | 'nothing'
create or replace function public.task_done(p_task bigint, p_ok boolean, p_result text, p_amount int, p_ref text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare t stripe_tasks; r registrations; g games;
begin
  -- Lock in the same order as everywhere else: game, sign-up, task.
  select * into g from games where id = (select r2.game_id from stripe_tasks t2 join registrations r2 on r2.id = t2.registration_id
                                          where t2.id = p_task) for update;
  perform 1 from registrations where id = (select registration_id from stripe_tasks where id = p_task) for update;
  select * into t from stripe_tasks where id = p_task for update;
  if not found or t.status <> 'pending' then return; end if;
  select * into r from registrations where id = t.registration_id for update;

  if not p_ok then
    -- Never give up on someone's money: after a few quick tries, keep trying every hour.
    update stripe_tasks set attempts = attempts + 1, last_error = left(p_error, 500),
           next_try_at = now() + make_interval(mins => least(60, 5 * (2 ^ least(attempts, 10))::int))
     where id = t.id;
    if t.attempts + 1 = 10 or (t.attempts + 1 > 10 and (t.attempts + 1 - 10) % 24 = 0) then
      perform notify_admins('admin_alert', 'Payment problem needs a look',
        case t.kind when 'release_or_refund' then 'A refund' when 'capture' then 'A charge' else 'Closing a payment page' end ||
        ' for ' || (select coalesce(full_name, email) from profiles where id = r.user_id) || ' (' || cat_name(g.category_id) || ' on ' ||
        fmt_day(g.kickoff_at) || ') has failed ' || (t.attempts + 1) || ' times. The app keeps trying every hour. Stripe said: ' ||
        left(coalesce(p_error,''), 200));
    end if;
    return;
  end if;

  update stripe_tasks set status = 'done', done_at = now() where id = t.id;

  -- An extra payment was returned. The sign-up's own payment is untouched.
  if t.payment_intent_id is not null then
    if p_result in ('released','refunded') then
      insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
      values (r.id, r.game_id, r.user_id, p_result, coalesce(p_amount, 0), p_ref);
      perform notify(r.user_id, 'refund_issued', 'Extra payment returned',
        'You paid twice for the same spot, so we returned the extra ' || fmt_money(p_amount) || '. Your spot isn''t affected.');
    end if;
    return;
  end if;

  if p_result in ('released','refunded') then
    update registrations set pay_state = p_result where id = r.id;
    insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
    values (r.id, r.game_id, r.user_id, p_result, coalesce(p_amount, r.amount_cents, 0), p_ref);
    if t.reason <> 'late payment' then
      perform notify(r.user_id, 'refund_issued', 'Refund on its way',
        case when p_result = 'released'
             then 'The ' || fmt_money(coalesce(p_amount, r.amount_cents)) || ' hold on your card was released. It usually disappears within a few days.'
             else 'We refunded ' || fmt_money(coalesce(p_amount, r.amount_cents)) || ' to your card. It can take 5–10 business days to show up.' end);
    end if;
  elsif p_result = 'captured' then
    -- Don't undo a refund that finished or started while this charge was being retried.
    update registrations set pay_state = 'captured' where id = r.id and pay_state = 'authorized';
    if not exists (select 1 from payment_events where registration_id = r.id and kind in ('captured','charged') and stripe_ref = p_ref) then
      insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
      values (r.id, r.game_id, r.user_id, 'captured', coalesce(p_amount, r.amount_cents, 0), p_ref);
    end if;
  elsif p_result = 'nothing' and t.kind = 'capture' and r.pay_state = 'authorized' then
    if r.status = 'confirmed' and game_phase(g) in ('open','closed') then
      -- Keep their spot for a while and ask them to pay again.
      update registrations set status = 'offered', reserved_by = 'card', pay_state = 'none', payment_intent_id = null, paid_at = null,
             checkout_session_id = null, checkout_url = null, offer_started_at = now(), offer_expires_at = reserve_deadline(g), offer_reminded = false,
             stripe_check_at = null
       where id = r.id returning * into r;
      perform notify(r.user_id, 'pay_again', 'Please pay again to keep your spot',
        'The hold on your card for ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) ||
        ' ran out before it could be charged, so you haven''t paid. Open the app and pay ' || fmt_money(g.price_cents) || ' by ' ||
        fmt_day(r.offer_expires_at) || ' at ' || fmt_time(r.offer_expires_at) || ', or the spot goes to the next person.');
    else
      update registrations set pay_state = 'released' where id = r.id;
    end if;
    perform notify_admins('admin_alert', 'A card couldn''t be charged',
      'The card hold for ' || (select coalesce(full_name, email) from profiles where id = r.user_id) || ' (' ||
      (select cat_name(category_id) || ' on ' || fmt_day(kickoff_at) from games where id = r.game_id) ||
      ') ended before it was charged, so they haven''t paid.' ||
      case when r.status = 'offered' then ' They were asked to pay again to keep their spot.' else '' end);
  elsif p_result = 'nothing' and t.kind = 'release_or_refund' and r.pay_state = 'refund_pending' then
    update registrations set pay_state = 'none' where id = r.id;
  end if;
end $$;

-- Money still owed for a sign-up because its refund came back and the organizer hasn't marked it as paid back.
create or replace function public.refund_owed(p_reg bigint) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when kind = 'refund_failed' then amount_cents else -amount_cents end), 0)::int from payment_events
   where registration_id = p_reg and (kind = 'refund_failed' or (kind = 'refunded' and stripe_ref = 'paid back outside Stripe')) $$;

-- Stripe says a refund came back (closed account, lost card…). The money is with the club again.
create or replace function public.refund_failed(p_refund text, p_pi text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e payment_events; r registrations; who text;
begin
  select * into e from payment_events where stripe_ref in (p_refund, p_pi) and kind = 'refunded' order by id limit 1;
  if not found and exists (select 1 from stripe_tasks t join registrations x on x.id = t.registration_id
                            where t.kind = 'release_or_refund' and t.status = 'pending' and coalesce(t.payment_intent_id, x.payment_intent_id) = p_pi) then
    raise exception 'refund not recorded yet';   -- Stripe sends its message again later
  end if;
  if e.id is null then return jsonb_build_object('result', 'unknown'); end if;
  select * into r from registrations where id = e.registration_id for update;
  if exists (select 1 from payment_events where stripe_ref = p_refund and kind = 'refund_failed') then
    return jsonb_build_object('result', 'already');
  end if;
  insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
  values (e.registration_id, e.game_id, e.user_id, 'refund_failed', e.amount_cents, p_refund);
  update registrations set pay_state = 'refund_failed' where id = r.id and payment_intent_id = p_pi and pay_state = 'refunded';
  select coalesce(full_name, email) into who from profiles where id = e.user_id;
  perform notify_admins('admin_alert', 'A refund came back',
    'The bank couldn''t accept the ' || fmt_money(e.amount_cents) || ' refund for ' || coalesce(who, 'a former player') ||
    coalesce(' (' || nullif(replace(p_reason, '_', ' '), '') || ')', '') || '. The money is back in your Stripe balance, so please pay them another way.' ||
    case when who is null then ' Their account was deleted. To see who it was, search for ' || coalesce(p_pi, p_refund) || ' in Stripe.' else '' end);
  if e.user_id is not null then
    perform notify(e.user_id, 'refund_failed', 'Your refund didn''t go through',
      'Your bank couldn''t accept the ' || fmt_money(e.amount_cents) || ' refund. The organizer has been told and will pay you back another way.');
  end if;
  return jsonb_build_object('result', 'recorded');
end $$;

-- The payment page this player has open for a game, so the server can ask Stripe about it when they come back.
create or replace function public.open_session(p_user uuid, p_game bigint) returns text
language sql stable security definer set search_path = public as $$
  select checkout_session_id from registrations
   where user_id = p_user and game_id = p_game and status in ('holding','offered') and pay_state = 'none' limit 1 $$;

-- Deleting an account also deletes its sign-ups, so wait until its money is settled.
create or replace function public.unsettled_reason(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from registrations r where r.user_id = p_user
              and (r.pay_state in ('authorized','refund_pending') or r.late_drop_refund = 'pending' or refund_owed(r.id) > 0
                   or (r.status in ('holding','offered') and r.checkout_session_id is not null)
                   -- Until a day after a game it can still be cancelled, and then this money goes back.
                   or (r.pay_state = 'captured' and exists (select 1 from games g where g.id = r.game_id and g.ends_at > now() - interval '1 day'))
                   or exists (select 1 from stripe_tasks t where t.registration_id = r.id and t.status <> 'done')))
    then 'This account still has a payment or refund in progress. Delete it once that is settled.' end $$;

create or replace function public.protect_unsettled() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if unsettled_reason(old.id) is not null then raise exception '%', unsettled_reason(old.id); end if;
  return old;
end $$;
drop trigger if exists protect_unsettled on public.profiles;
create trigger protect_unsettled before delete on public.profiles for each row execute function public.protect_unsettled();

-- Can this person be deleted now? All their money is finished with (unsettled_reason)…
create or replace function public.person_settled(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select unsettled_reason(p_user) is null
     -- …and they have been told about it.
     and not exists (select 1 from outbox where user_id = p_user and status in ('pending','sending')
                      and kind in ('removed','refund_issued','refund_failed','late_payment','game_cancelled')) $$;

-- Deletes people whose deletion was asked for, as soon as their payments are settled. Deleting the sign-in account removes
-- the profile and everything tied to it. Payment records stay without a name, and the accepted waiver is kept as proof.
-- Returns what went wrong, if anything.
create or replace function public.finish_deletions() returns text
language plpgsql security definer set search_path = public as $$
declare p profiles; err text;
begin
  for p in select * from profiles where delete_requested_at is not null and not is_admin for update skip locked loop
    continue when not person_settled(p.id);
    begin                                                   -- a problem with one person must not stop the others
      update waiver_acceptances set deleted_at = now() where user_id = p.id;
      delete from invites where used_by = p.id;
      delete from auth.users where id = p.id;
    exception when others then err := concat_ws('; ', err, sqlerrm);
    end;
  end loop;
  return err;
end $$;

-- Details nobody needs any more. These periods are promised on the privacy page (public/privacy.html).
create or replace function public.tidy() returns void
language sql security definer set search_path = public as $$
  delete from outbox where status in ('sent','failed') and created_at < now() - interval '90 days';
  delete from invites where used_by is null and coalesce(used_at, expires_at) < now() - interval '30 days';
  delete from waiver_acceptances where deleted_at < now() - interval '3 years' $$;

-- Notifications for the server to send (email + push).
create or replace function public.take_outbox(p_limit int default 25) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ids bigint[];
begin
  -- Never keep re-sending a message whose result was lost.
  update outbox set status = 'failed'
   where status = 'sending' and attempts >= 5 and taken_at < now() - interval '10 minutes';
  select array_agg(id) into ids from (
    select id from outbox
     where (status = 'pending' and (attempts = 0 or taken_at < now() - make_interval(mins => 5 * attempts)))
        or (status = 'sending' and taken_at < now() - interval '10 minutes' and attempts < 5)
     order by id limit p_limit for update skip locked) x;
  if ids is null then return '[]'::jsonb; end if;
  update outbox set status = 'sending', taken_at = now(), attempts = attempts + 1 where id = any(ids);
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'id', o.id, 'kind', o.kind, 'attempts', o.attempts, 'title', o.title, 'body', o.body,
            'email', p.email, 'name', p.full_name,
            'subs', coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint))
                                from push_subscriptions s where s.user_id = o.user_id), '[]'::jsonb))
            order by o.id), '[]'::jsonb)
          from outbox o join profiles p on p.id = o.user_id where o.id = any(ids));
end $$;

create or replace function public.outbox_result(p_sent bigint[], p_failed bigint[], p_dead_endpoints text[])
returns void language plpgsql security definer set search_path = public as $$
begin
  update outbox set status = 'sent', sent_at = now() where id = any(coalesce(p_sent, '{}'));
  update outbox set status = case when attempts >= 10 then 'failed' else 'pending' end
   where id = any(coalesce(p_failed, '{}'));
  -- Tell the organizers once a day at most. Their phone alert still works when email doesn't.
  if exists (select 1 from outbox where id = any(coalesce(p_failed, '{}')) and status = 'failed')
     and not exists (select 1 from outbox where kind = 'admin_mail_alert' and created_at > now() - interval '1 day') then
    perform notify_admins('admin_mail_alert', 'Some emails aren''t being delivered',
      'At least one email still failed after 10 tries. The player can see the message in the app. If this keeps happening, check the Gmail app password.');
  end if;
  delete from push_subscriptions where endpoint = any(coalesce(p_dead_endpoints, '{}'));
end $$;

-- Push notifications
-- Only the real browser push services are accepted, so the server can't be pointed at other addresses.
create or replace function public.push_endpoint_ok(p_endpoint text) returns boolean
language sql immutable as $$
  select length(p_endpoint) <= 1000 and p_endpoint ~
    '^https://(fcm\.googleapis\.com|jmt17\.google\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/' $$;

create or replace function public.save_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = public as $$
declare p profiles := me();
begin
  if push_endpoint_ok(p_endpoint) is not true then raise exception 'This browser''s notifications aren''t supported.'; end if;
  insert into push_subscriptions (endpoint, user_id, p256dh, auth) values (p_endpoint, p.id, left(p_p256dh, 200), left(p_auth, 200))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
  -- Keep each person's five newest devices.
  delete from push_subscriptions where user_id = p.id and endpoint <> p_endpoint and endpoint not in (
    select endpoint from push_subscriptions where user_id = p.id and endpoint <> p_endpoint order by created_at desc limit 4);
end $$;

create or replace function public.remove_push(p_endpoint text) returns void
language plpgsql security definer set search_path = public as $$
declare p profiles := me();
begin
  delete from push_subscriptions where endpoint = p_endpoint and user_id = p.id;
end $$;

create or replace function public.latest_for_endpoint(p_endpoint text) returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object('title', o.title, 'body', o.body)
    from push_subscriptions s join outbox o on o.user_id = s.user_id
   where s.endpoint = p_endpoint and o.created_at > now() - interval '3 hours'
   order by o.id desc limit 1 $$;

create or replace function public.get_secret(p_key text) returns text
language sql security definer set search_path = public as $$ select value from app_secrets where key = p_key $$;

create or replace function public.set_secret(p_key text, p_value text) returns void
language sql security definer set search_path = public as $$
  insert into app_secrets (key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value, updated_at = now() $$;

create or replace function public.public_config() returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object('vapid_public_key', (select value from app_secrets where key = 'vapid_public'),
                            'club', (select club_name from settings where id = 1)) $$;

-- ---------------------------------------------------------------------
-- Organizer (admin) tools
-- ---------------------------------------------------------------------

-- Upcoming (and recent) games for the organizer's Games screen.
create or replace function public.admin_schedule() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  return jsonb_build_object(
    'categories', (select jsonb_agg(to_jsonb(c) order by c.sort) from categories c),
    'games', coalesce((select jsonb_agg(game_json(g) order by g.kickoff_at)
                         from games g where g.ends_at > now() - interval '1 day'), '[]'::jsonb));
end $$;

create or replace function public.admin_board(p_game bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); g games;
begin
  select * into g from games where id = p_game;
  if not found then raise exception 'That game doesn''t exist anymore.'; end if;
  return jsonb_build_object(
    'game', game_json(g),
    'registrations', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'status', r.status, 'name', pr.full_name, 'email', pr.email, 'phone', pr.phone,
        'user_id', pr.id, 'blocked', pr.blocked, 'badges', badges_of(pr.id), 'pay_state', r.pay_state, 'amount_cents', r.amount_cents,
        'sort_at', r.sort_at, 'created_at', r.created_at, 'paid_at', r.paid_at, 'is_manual', r.is_manual,
        'hold_expires_at', r.hold_expires_at, 'offer_expires_at', r.offer_expires_at,
        'refund_owed', refund_owed(r.id), 'late_drop_refund', r.late_drop_refund, 'reserved_by', r.reserved_by) order by r.sort_at, r.id)
      from registrations r join profiles pr on pr.id = r.user_id where r.game_id = g.id), '[]'::jsonb),
    'collected_cents', coalesce((select sum(case when kind in ('charged','captured','refund_failed') then amount_cents
                                                when kind = 'refunded' then -amount_cents else 0 end)
                                   from payment_events where game_id = g.id), 0),
    'on_hold_cents', coalesce((select sum(amount_cents) from registrations
                                where game_id = g.id and pay_state = 'authorized'), 0),
    'failed_tasks', (select count(*) from stripe_tasks where status = 'failed' or (status = 'pending' and attempts >= 5)),
    -- Man of the Match: full vote count (organizers only).
    'motm', jsonb_build_object('state', g.motm_state, 'closes_at', g.motm_closes_at,
              'voters', (select count(*) from motm_votes where game_id = g.id),
              'players', (select count(*) from registrations where game_id = g.id and status = 'confirmed'),
              'tally', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(pr.full_name, 'Player'), 'votes', t.n,
                                   'winner', exists (select 1 from motm_winners mw where mw.game_id = g.id and mw.user_id = t.candidate_id))
                                   order by t.n desc, pr.full_name)
                                  from (select candidate_id, count(*) n from motm_votes where game_id = g.id group by candidate_id) t
                                  join profiles pr on pr.id = t.candidate_id), '[]'::jsonb)));
end $$;

-- Add one game, or a game every week between two dates.
create or replace function public.admin_add_games(p_category text, p_first date, p_last date, p_time time) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); d date := p_first; n int := 0; before int; g games;
begin
  if p_last is null then p_last := p_first; end if;
  if p_first is null then raise exception 'Please choose a date.'; end if;
  if p_first < (now() at time zone tz())::date then raise exception 'That date has already passed.'; end if;
  if p_last < p_first then raise exception 'The last date is before the first date.'; end if;
  if p_last - p_first > 400 then raise exception 'Please add at most about a year of games at a time.'; end if;
  while d <= p_last loop
    select count(*) into before from games;
    g := make_game(p_category, d, p_time);
    if (select count(*) from games) > before then n := n + 1; end if;
    d := d + 7;
  end loop;
  return jsonb_build_object('ok', true, 'added', n);
end $$;

-- Delete a scheduled game nobody has signed up for (otherwise cancel it instead).
create or replace function public.admin_delete_game(p_game bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  if exists (select 1 from registrations where game_id = p_game) then
    raise exception 'People have signed up for this game. Use "Cancel this game" instead, so they''re refunded and notified.';
  end if;
  delete from games where id = p_game;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.invite_json(i public.invites) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', i.id, 'phone', i.phone, 'name', i.name, 'categories', to_jsonb(i.category_ids),
    'token', i.token, 'sent_at', i.sent_at, 'started', i.accounts > 0, 'expires_at', i.expires_at, 'state', invite_open(i)) $$;

-- Invite a mobile number. Inviting it again renews the invitation; a link that still works stays the same.
create or replace function public.admin_invite(p_phone text, p_name text, p_categories text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); ph text := norm_phone(p_phone); nm text := nullif(left(clean_name(p_name), 60), '');
        i invites; p profiles; fresh text := replace(gen_random_uuid()::text, '-', ''); cats text[];
begin
  if ph is null then raise exception 'That doesn''t look like a mobile number.'; end if;
  select array_agg(id order by sort) into cats from categories where active and id = any(p_categories);
  if cats is null then raise exception 'Choose at least one game group.'; end if;
  select * into i from invites where phone = ph for update;
  select * into p from profiles x where (norm_phone(x.phone) = ph or x.id = i.used_by) and (x.blocked or in_club(x.id))
   order by x.blocked desc limit 1;
  if found then
    raise exception '% %', coalesce(p.full_name, p.email),
      case when p.blocked then 'has this number and is blocked. Unblock them first.'
           else 'already has this number and an account. Use Manage under Everyone to change their groups.' end;
  end if;
  insert into invites as v (phone, name, category_ids, token, created_by, expires_at)
  values (ph, nm, cats, fresh, a.id, now() + interval '14 days')
  on conflict (phone) do update set
    name = coalesce(excluded.name, v.name), category_ids = excluded.category_ids, created_by = excluded.created_by,
    created_at = now(), expires_at = excluded.expires_at, accounts = 0, wrong_tries = 0, used_at = null, used_by = null,
    token   = case when invite_open(v) = 'ok' then v.token else excluded.token end,
    sent_at = case when invite_open(v) = 'ok' then v.sent_at end
  returning * into i;
  return invite_json(i);
end $$;

create or replace function public.admin_invite_sent(p_invite bigint) returns void
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  update invites set sent_at = now() where id = p_invite and used_at is null;
end $$;

create or replace function public.admin_invite_cancel(p_invite bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  delete from invites where id = p_invite and used_at is null;
  if not found then raise exception 'That invitation has already been used.'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- A member got a new number.
create or replace function public.admin_set_phone(p_user uuid, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); ph text := norm_phone(p_phone); other text;
begin
  if ph is null then raise exception 'That doesn''t look like a mobile number.'; end if;
  if exists (select 1 from invites where used_by = p_user) and not exists
     (select 1 from profiles where id = p_user and is_admin) and not exists
     (select 1 from memberships where user_id = p_user and status = 'approved') then
    raise exception 'Approve them first. Their number is part of the request.';
  end if;
  select coalesce(full_name, email) into other from profiles x
   where x.id <> p_user and norm_phone(x.phone) = ph and (x.blocked or in_club(x.id)) limit 1;
  if found then raise exception '% already has this number.', other; end if;
  update profiles set phone = ph where id = p_user;
  if not found then raise exception 'Player not found.'; end if;
  delete from invites where phone = ph and used_by is distinct from p_user;
  update invites set phone = ph where used_by = p_user;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_members() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  return jsonb_build_object(
    'categories', (select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'badge', c.badge) order by c.sort)
                     from categories c where c.active),
    'invites', coalesce((select jsonb_agg(invite_json(i) order by i.sent_at is not null, i.created_at desc, i.id)
                           from invites i where i.used_at is null), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.full_name, 'email', p.email, 'phone', p.phone, 'blocked', p.blocked,
        'is_admin', p.is_admin, 'created_at', p.created_at, 'deleting', p.delete_requested_at is not null,
        'invited', (select jsonb_build_object('name', i.name, 'phone', i.phone) from invites i where i.used_by = p.id),
        'memberships', coalesce((select jsonb_object_agg(m.category_id, jsonb_build_object('status', m.status, 'requested_at', m.requested_at))
                                   from memberships m where m.user_id = p.id), '{}'::jsonb),
        'games_played', (select count(*) from registrations r join games g on g.id = r.game_id
                           where r.user_id = p.id and r.status = 'confirmed' and g.ends_at <= now() and not g.is_test))
        order by lower(coalesce(p.full_name, p.email))) from profiles p), '[]'::jsonb));
end $$;

-- Approve / decline / remove someone's membership in a category.
create or replace function public.admin_set_membership(p_user uuid, p_category text, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); c categories; old text;
begin
  if p_status not in ('approved','declined','removed') then raise exception 'Unknown choice.'; end if;
  select * into c from categories where id = p_category;
  if not found then raise exception 'Unknown game group.'; end if;
  select status into old from memberships where user_id = p_user and category_id = p_category;
  if p_status = 'declined' and old = 'approved' then
    raise exception 'They were already approved. To take them out, use Manage under Everyone.';
  end if;
  if p_status = 'approved' and old is distinct from 'approved'
     and number_taken((select phone from profiles where id = p_user), p_user) then
    raise exception 'Someone else in the club has the same mobile number. Remove or decline them first, or change the number.';
  end if;
  insert into memberships (user_id, category_id, status, requested_at, decided_at, decided_by)
  values (p_user, p_category, p_status, now(), now(), a.id)
  on conflict (user_id, category_id) do update set status = p_status, decided_at = now(), decided_by = a.id;
  if p_status = 'approved' and old is distinct from 'approved' then
    perform notify(p_user, 'membership_approved', 'You''re approved for ' || c.name || ' ✓',
      'Welcome to ' || (select club_name from settings where id = 1) || ' ' || c.name ||
      '! You''ll get an email when sign-ups open for each game.');
  elsif p_status = 'declined' and old = 'pending' then
    perform notify(p_user, 'membership_declined', c.name || ' request',
      'Your request to join ' || c.name || ' wasn''t approved this time. Contact the organizer if you have questions.');
  end if;
  if not is_member(p_user, p_category) then perform release_unpaid(p_user, p_category); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_remove(p_reg bigint, p_refund boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); r registrations; g games;
begin
  select * into r from registrations where id = p_reg;
  if not found then raise exception 'Player not found.'; end if;
  select * into g from games where id = r.game_id for update;
  select * into r from registrations where id = p_reg for update;
  if r.status not in ('holding','confirmed','waitlisted','offered') then
    raise exception 'That player is not on the list anymore.';
  end if;
  update registrations set status = 'removed', ended_at = now() where id = r.id returning * into r;
  perform close_session(r);
  if p_refund then
    perform give_money_back(r, 'removed by organizer');
  elsif r.pay_state = 'authorized' then
    perform enqueue_task(r.id, 'capture', 'removed without refund');
  end if;
  perform notify(r.user_id, 'removed', 'You were removed from the game',
    'The organizer removed you from ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || '.' ||
    case when p_refund and r.pay_state in ('authorized','captured') then ' Your payment is being returned.'
         when r.pay_state in ('authorized','captured') then ' Your payment was not refunded. Questions? Reply to this email.' else '' end);
  perform promote(g.id);
  return jsonb_build_object('ok', true);
end $$;

-- Refund someone who is no longer on the list (dropped late, or removed without a refund).
create or replace function public.admin_refund(p_reg bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); r registrations;
begin
  perform 1 from games where id = (select game_id from registrations where id = p_reg) for update;
  select * into r from registrations where id = p_reg for update;
  if not found then raise exception 'Player not found.'; end if;
  if r.status in ('holding','confirmed','waitlisted','offered') then
    raise exception 'That player is still on the list. Remove them and choose refund.';
  end if;
  if not give_money_back(r, 'refunded by organizer') then raise exception 'There is no payment to refund.'; end if;
  update registrations set late_drop_refund = case when late_drop_refund is not null then 'refunded' end where id = r.id;
  return jsonb_build_object('ok', true);
end $$;

-- A refund came back and the organizer has paid the player another way.
create or replace function public.admin_settle_refund(p_reg bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); r registrations; owed int;
begin
  select * into r from registrations where id = p_reg for update;
  owed := refund_owed(p_reg);
  if r.id is null or owed <= 0 then raise exception 'There is no returned refund to settle.'; end if;
  update registrations set pay_state = 'refunded' where id = p_reg and pay_state = 'refund_failed';
  insert into payment_events (registration_id, game_id, user_id, kind, amount_cents, stripe_ref)
  values (r.id, r.game_id, r.user_id, 'refunded', owed, 'paid back outside Stripe');
  return jsonb_build_object('ok', true);
end $$;

-- Try every stuck payment again right away instead of waiting for the hourly try.
create or replace function public.admin_retry_payments() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); n int;
begin
  update stripe_tasks set status = 'pending', next_try_at = now() where status = 'failed' or (status = 'pending' and attempts > 0);
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'retrying', n);
end $$;

create or replace function public.admin_add(p_game bigint, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); g games; p profiles; r registrations;
begin
  select * into g from games where id = p_game for update;
  if not found then raise exception 'That game doesn''t exist anymore.'; end if;
  if g.cancelled_at is not null then raise exception 'This game was cancelled.'; end if;
  select * into p from profiles where id = p_user;
  if not found then raise exception 'Player not found.'; end if;
  if p.blocked then raise exception '% is blocked. Unblock them first.', coalesce(p.full_name, p.email); end if;
  if not is_member(p.id, g.category_id) then
    raise exception '% isn''t approved for %. Approve them first.', coalesce(p.full_name, p.email), cat_name(g.category_id);
  end if;
  if exists (select 1 from registrations where game_id = g.id and user_id = p_user
              and status in ('holding','confirmed','waitlisted','offered')) then
    raise exception '% is already on the list. Remove them first.', coalesce(p.full_name, p.email);
  end if;
  if active_count(g.id) >= g.max_players then
    raise exception 'The game is full (% players). Remove someone or raise the player limit first.', g.max_players;
  end if;
  if game_phase(g) = 'done' then raise exception 'This game is already over.'; end if;
  -- The spot is set aside, but the player still pays for it (in the app) by the deadline.
  r := reserve_spot(g, p_user, 'organizer');
  if r.status = 'confirmed' then
    perform notify(p_user, 'added', 'You''re in! ✓',
      'The organizer added you to ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ' at ' ||
      fmt_time(g.kickoff_at) || ' (' || g.location || '). This game is free.');
    return jsonb_build_object('ok', true);
  end if;
  perform notify(p_user, 'reserved', 'A spot is saved for you — please pay ⚽',
    'The organizer saved you a spot in ' || cat_name(g.category_id) || ' on ' || fmt_day(g.kickoff_at) || ' at ' ||
    fmt_time(g.kickoff_at) || ' (' || g.location || '). Open the app and pay ' || fmt_money(g.price_cents) ||
    ' by ' || fmt_day(r.offer_expires_at) || ' at ' || fmt_time(r.offer_expires_at) ||
    ' to confirm it, or it goes to the next person.');
  return jsonb_build_object('ok', true, 'pay_by', r.offer_expires_at);
end $$;

create or replace function public.admin_move(p_reg bigint, p_direction text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); r registrations; other registrations; waiting boolean; tmp timestamptz;
begin
  select * into r from registrations where id = p_reg;
  if not found then raise exception 'Player not found.'; end if;
  perform 1 from games where id = r.game_id for update;
  -- Same two lists the organizer sees: a saved spot belongs to the players, not the waitlist.
  waiting := r.status = 'waitlisted' or (r.status = 'offered' and r.reserved_by is null);
  if p_direction = 'up' then
    select * into other from registrations where game_id = r.game_id and status in ('holding','confirmed','waitlisted','offered')
       and (status = 'waitlisted' or (status = 'offered' and reserved_by is null)) = waiting
       and (sort_at, id) < (r.sort_at, r.id) order by sort_at desc, id desc limit 1;
  else
    select * into other from registrations where game_id = r.game_id and status in ('holding','confirmed','waitlisted','offered')
       and (status = 'waitlisted' or (status = 'offered' and reserved_by is null)) = waiting
       and (sort_at, id) > (r.sort_at, r.id) order by sort_at, id limit 1;
  end if;
  if not found then return jsonb_build_object('ok', true); end if;
  tmp := r.sort_at;
  if tmp = other.sort_at then tmp := tmp + case when p_direction = 'up' then interval '1 microsecond' else interval '-1 microsecond' end; end if;
  update registrations set sort_at = other.sort_at where id = r.id;
  update registrations set sort_at = tmp where id = other.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_cancel_game(p_game bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); g games; r registrations; n int := 0;
begin
  select * into g from games where id = p_game for update;
  if not found then raise exception 'That game doesn''t exist anymore.'; end if;
  if g.cancelled_at is not null then raise exception 'This game is already cancelled.'; end if;
  -- A washed-out game is often cancelled that night or the next day, so allow a day after it ends.
  if now() > g.ends_at + interval '1 day' then
    raise exception 'This game is already over. To refund someone, remove them from the list and choose refund.';
  end if;
  update games set cancelled_at = now(), cancel_reason = nullif(trim(p_reason), ''),
                   motm_state = case when motm_state = 'open' then 'skipped' else motm_state end
   where id = g.id;
  for r in select * from registrations where game_id = g.id and status in ('holding','confirmed','waitlisted','offered') for update loop
    update registrations set status = 'cancelled', ended_at = now() where id = r.id;
    perform close_session(r);
    perform give_money_back(r, 'game cancelled');
    perform notify(r.user_id, 'game_cancelled', 'Game cancelled',
      'The ' || cat_name(g.category_id) || ' game on ' || fmt_day(g.kickoff_at) || ' is cancelled' ||
      coalesce(' (' || nullif(trim(p_reason), '') || ')', '') || '.' ||
      case when r.pay_state in ('authorized','captured') then ' Your payment is being returned automatically.' else '' end);
    n := n + 1;
  end loop;
  -- People who dropped late or were removed without a refund: refund those too, since the game isn't happening.
  for r in select * from registrations where game_id = g.id
             and (late_drop_refund in ('pending','forfeited') or (status = 'removed' and pay_state in ('authorized','captured'))) for update loop
    update registrations set late_drop_refund = case when late_drop_refund is not null then 'refunded' end where id = r.id;
    perform give_money_back(r, 'game cancelled');
  end loop;
  return jsonb_build_object('ok', true, 'players', n);
end $$;

create or replace function public.admin_update_game(p_game bigint, p_location text, p_max_players int, p_kickoff_time time) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); g games; n games; c categories; k timestamptz;
begin
  select * into g from games where id = p_game for update;
  if not found then raise exception 'That game doesn''t exist anymore.'; end if;
  if game_phase(g) in ('done','cancelled') then raise exception 'This game is over or cancelled, so it can''t be changed.'; end if;
  if p_max_players not between 2 and 100 then raise exception 'Max players must be between 2 and 100.'; end if;
  select * into c from categories where id = g.category_id;
  if p_max_players is not null and p_max_players < active_count(g.id) then
    raise exception 'There are already % players. Remove some before lowering the limit.', active_count(g.id);
  end if;
  k := case when p_kickoff_time is null then g.kickoff_at
            else local_ts((g.kickoff_at at time zone tz())::date, p_kickoff_time) end;
  if k <> g.kickoff_at and k <= now() then raise exception 'That kickoff time has already passed.'; end if;
  if exists (select 1 from games x where x.category_id = g.category_id and x.kickoff_at = k and x.id <> g.id) then
    raise exception 'There is already a game at that time.';
  end if;
  update games set location = coalesce(nullif(trim(p_location), ''), location),
                   max_players = coalesce(p_max_players, max_players),
                   kickoff_at = k,
                   ends_at = case when is_test then ends_at else k + make_interval(mins => c.duration_minutes) end,
                   closes_at = case when is_test then closes_at else k - make_interval(mins => c.close_minutes_before) end
   where id = g.id returning * into n;
  -- Moved later after sign-ups had closed: they are open again, so they need closing again.
  if g.closed_processed and n.closes_at > now() then update games set closed_processed = false where id = g.id; end if;
  -- Players plan around the time and place, so tell everyone on the list when either changes.
  if n.kickoff_at <> g.kickoff_at or n.location <> g.location then
    insert into outbox (user_id, kind, title, body)
    select user_id, 'game_changed', 'Game details changed ⚠️',
           cat_name(g.category_id) || ' on ' || fmt_day(n.kickoff_at) || ' is now at ' || fmt_time(n.kickoff_at) || ', ' || n.location ||
           '. (It was ' || fmt_time(g.kickoff_at) || ', ' || g.location || '.)'
      from registrations where game_id = g.id and status in ('holding','confirmed','waitlisted','offered');
  end if;
  perform promote(g.id);
  return jsonb_build_object('ok', true);
end $$;

-- Club-wide settings.
create or replace function public.admin_update_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  update settings set
    club_name            = coalesce(nullif(trim(p->>'club_name'), ''), club_name),
    hold_minutes         = coalesce((p->>'hold_minutes')::int, hold_minutes),
    offer_minutes        = coalesce((p->>'offer_minutes')::int, offer_minutes),
    late_offer_minutes   = coalesce((p->>'late_offer_minutes')::int, late_offer_minutes),
    quiet_start          = coalesce((p->>'quiet_start')::time, quiet_start),
    quiet_end            = coalesce((p->>'quiet_end')::time, quiet_end),
    updated_at           = now()
  where id = 1;
  return jsonb_build_object('ok', true);
end $$;

-- Defaults for new games in one category (existing games keep their own details).
create or replace function public.admin_update_category(p_category text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  update categories set
    name                 = coalesce(nullif(trim(p->>'name'), ''), name),
    location             = coalesce(nullif(trim(p->>'location'), ''), location),
    price_cents          = coalesce((p->>'price_cents')::int, price_cents),
    max_players          = coalesce((p->>'max_players')::int, max_players),
    kickoff_time         = coalesce((p->>'kickoff_time')::time, kickoff_time),
    duration_minutes     = coalesce((p->>'duration_minutes')::int, duration_minutes),
    opens_dow            = coalesce((p->>'opens_dow')::int, opens_dow),
    opens_time           = coalesce((p->>'opens_time')::time, opens_time),
    close_minutes_before = coalesce((p->>'close_minutes_before')::int, close_minutes_before),
    drop_deadline_dow    = coalesce((p->>'drop_deadline_dow')::int, drop_deadline_dow),
    drop_deadline_time   = coalesce((p->>'drop_deadline_time')::time, drop_deadline_time),
    motm_enabled         = coalesce((p->>'motm_enabled')::boolean, motm_enabled),
    motm_close_dow       = coalesce((p->>'motm_close_dow')::int, motm_close_dow),
    motm_close_time      = coalesce((p->>'motm_close_time')::time, motm_close_time)
  where id = p_category;
  if not found then raise exception 'Unknown game group.'; end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_settings() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  return jsonb_build_object('settings', (select to_jsonb(s) from settings s where id = 1),
                            'categories', (select jsonb_agg(to_jsonb(c) order by c.sort) from categories c));
end $$;

create or replace function public.admin_message(p_game bigint, p_title text, p_body text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); n int;
begin
  if coalesce(trim(p_body), '') = '' then raise exception 'Please write a message.'; end if;
  insert into outbox (user_id, kind, title, body)
  select distinct user_id, 'admin_message', coalesce(nullif(trim(p_title), ''), 'Message from the organizer'), trim(p_body)
    from registrations where game_id = p_game and status in ('holding','confirmed','waitlisted','offered');
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'sent_to', n);
end $$;

create or replace function public.admin_block(p_user uuid, p_blocked boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  if p_user = a.id then raise exception 'You can''t block yourself.'; end if;
  if p_blocked and exists (select 1 from profiles where id = p_user and is_admin) then
    raise exception 'Remove them as organizer first.';
  end if;
  update profiles set blocked = p_blocked,
         delete_requested_at = case when p_blocked then delete_requested_at end   -- unblocking also calls off a deletion
   where id = p_user;
  if p_blocked then perform release_unpaid(p_user); end if;
  return jsonb_build_object('ok', true);
end $$;

-- Make someone an organizer (or remove them). Organizers see the Organizer dashboard.
-- Delete a person for good. If a payment is still being settled they are blocked at once, and the every-minute job
-- finishes the deletion when it is done.
create or replace function public.admin_delete_person(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin(); p profiles; g games; err text;
begin
  select * into p from profiles where id = p_user;
  if not found then raise exception 'Player not found.'; end if;
  if p.id = a.id then raise exception 'You can''t delete yourself.'; end if;
  if p.is_admin or is_organizer_email(p.email) then raise exception 'Remove them as organizer first.'; end if;
  select x.* into g from games x join registrations r on r.game_id = x.id
   where r.user_id = p.id and r.status = 'confirmed' and x.cancelled_at is null and x.ends_at > now() order by x.kickoff_at limit 1;
  if found then
    raise exception '% has a spot in % on %. Remove them from that game first, so you can choose whether to refund them.',
      coalesce(p.full_name, p.email), cat_name(g.category_id), fmt_day(g.kickoff_at);
  end if;
  update profiles set blocked = true, delete_requested_at = coalesce(delete_requested_at, now()) where id = p.id;
  perform release_unpaid(p.id);
  -- They may have paid while we were waiting for the games to be free.
  if exists (select 1 from registrations r join games x on x.id = r.game_id
              where r.user_id = p.id and r.status = 'confirmed' and x.cancelled_at is null and x.ends_at > now()) then
    raise exception 'They just paid for a spot. Remove them from that game first, so you can choose whether to refund them.';
  end if;
  err := finish_deletions();
  return jsonb_build_object('done', not exists (select 1 from profiles where id = p.id), 'problem', err is not null);
end $$;

create or replace function public.admin_set_organizer(p_user uuid, p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  if p_user = a.id and not p_on then raise exception 'You can''t remove yourself as organizer.'; end if;
  if p_on and exists (select 1 from profiles where id = p_user and delete_requested_at is not null) then
    raise exception 'They''re being deleted. Choose "Keep them after all" first.';
  end if;
  update profiles set is_admin = p_on where id = p_user;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_games() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', g.id, 'kickoff_at', g.kickoff_at, 'category', cat_name(g.category_id), 'location', g.location,
      'cancelled', g.cancelled_at is not null,
      'players', (select count(*) from registrations r where r.game_id = g.id and r.status = 'confirmed'),
      'collected_cents', coalesce((select sum(case when kind in ('charged','captured','refund_failed') then amount_cents
                                                  when kind = 'refunded' then -amount_cents else 0 end)
                                     from payment_events e where e.game_id = g.id), 0))
      order by g.kickoff_at desc) from games g where g.kickoff_at < now()), '[]'::jsonb);
end $$;

create or replace function public.admin_payments() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
      'date', e.created_at, 'game', g.kickoff_at, 'category', cat_name(g.category_id), 'player', p.full_name, 'email', p.email,
      'kind', e.kind, 'amount_cents', e.amount_cents, 'stripe_ref', e.stripe_ref) order by e.id desc)
    from payment_events e left join games g on g.id = e.game_id left join profiles p on p.id = e.user_id), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Ideas for the app
-- ---------------------------------------------------------------------
create or replace function public.send_idea(p_text text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me(); t text := btrim(coalesce(p_text, ''), E' \t\r\n');
begin
  if p.blocked or not (p.is_admin or exists (select 1 from memberships where user_id = p.id and status = 'approved')) then
    raise exception 'Only members can send ideas.';
  end if;
  if t = '' then raise exception 'Please write your idea first.'; end if;
  if length(t) > 500 then raise exception 'Please keep it under 500 characters.'; end if;
  perform 1 from profiles where id = p.id for update;       -- one at a time, so the limit holds
  -- Sent again after a lost connection: it is already here.
  if exists (select 1 from ideas where user_id = p.id and body = t) then return jsonb_build_object('ok', true); end if;
  if (select count(*) from ideas where user_id = p.id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'That''s 5 ideas today, thank you! Please send the next one tomorrow.';
  end if;
  insert into ideas (user_id, body) values (p.id, t);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_ideas() returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'user_id', i.user_id, 'name', p.full_name,
      'text', i.body, 'at', i.created_at) order by i.id desc)
    from ideas i join profiles p on p.id = i.user_id), '[]'::jsonb);
end $$;

create or replace function public.admin_delete_idea(p_idea bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_admin();
begin
  delete from ideas where id = p_idea;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  -- Everything is private by default…
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- …except what signed-in players and the organizer use from the website.
grant execute on function public.get_home()                                   to authenticated;
grant execute on function public.my_history()                                 to authenticated;
grant execute on function public.save_profile(text, text, boolean, text[], int) to authenticated;
grant execute on function public.request_membership(text)                     to authenticated;
grant execute on function public.drop_out(bigint)                             to authenticated;
grant execute on function public.save_push(text, text, text)                  to authenticated;
grant execute on function public.remove_push(text)                            to authenticated;
grant execute on function public.public_config()                              to anon, authenticated;
grant execute on function public.admin_schedule()                             to authenticated;
grant execute on function public.admin_board(bigint)                          to authenticated;
grant execute on function public.admin_add_games(text, date, date, time)      to authenticated;
grant execute on function public.admin_delete_game(bigint)                    to authenticated;
grant execute on function public.admin_members()                              to authenticated;
grant execute on function public.admin_invite(text, text, text[])             to authenticated;
grant execute on function public.admin_set_phone(uuid, text)                  to authenticated;
grant execute on function public.admin_invite_sent(bigint)                    to authenticated;
grant execute on function public.admin_invite_cancel(bigint)                  to authenticated;
grant execute on function public.redeem_invite(text, text, boolean, text, int) to authenticated;
grant execute on function public.invite_status(text)                          to anon, authenticated;
grant execute on function public.admin_set_membership(uuid, text, text)       to authenticated;
grant execute on function public.admin_remove(bigint, boolean)                to authenticated;
grant execute on function public.admin_add(bigint, uuid)                      to authenticated;
grant execute on function public.admin_refund(bigint)                        to authenticated;
grant execute on function public.admin_settle_refund(bigint)                 to authenticated;
grant execute on function public.admin_retry_payments()                      to authenticated;
grant execute on function public.admin_move(bigint, text)                     to authenticated;
grant execute on function public.admin_cancel_game(bigint, text)              to authenticated;
grant execute on function public.admin_update_game(bigint, text, int, time)   to authenticated;
grant execute on function public.admin_update_settings(jsonb)                 to authenticated;
grant execute on function public.admin_update_category(text, jsonb)           to authenticated;
grant execute on function public.admin_settings()                             to authenticated;
grant execute on function public.admin_message(bigint, text, text)            to authenticated;
grant execute on function public.admin_block(uuid, boolean)                   to authenticated;
grant execute on function public.admin_delete_person(uuid)                    to authenticated;
grant execute on function public.admin_set_organizer(uuid, boolean)           to authenticated;
grant execute on function public.admin_games()                                to authenticated;
grant execute on function public.admin_payments()                             to authenticated;
grant execute on function public.motm_vote(bigint, uuid)                      to authenticated;
grant execute on function public.motm_history()                               to authenticated;
grant execute on function public.send_idea(text)                              to authenticated;
grant execute on function public.admin_ideas()                                to authenticated;
grant execute on function public.admin_delete_idea(bigint)                    to authenticated;
