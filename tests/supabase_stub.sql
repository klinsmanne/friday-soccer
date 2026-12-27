-- Minimal stand-in for Supabase's built-in pieces, for local testing only.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb);
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- Test clock: lets tests jump in time.
create or replace function public.clock() returns timestamptz language sql stable as
  $$ select coalesce(nullif(current_setting('test.now', true), '')::timestamptz, now()) $$;
-- The app is invite-only, so tests that need people make an invitation for each of them.
create or replace function auth.test_invited() returns jsonb language plpgsql as $$
declare t text := gen_random_uuid()::text;
begin
  insert into public.invites (phone, category_ids, token, expires_at) values ('test ' || t, '{friday}', t, public.clock() + interval '1 day');
  return jsonb_build_object('invite', t);
end $$;
