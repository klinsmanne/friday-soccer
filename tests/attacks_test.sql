-- A stranger with an account (signed in, never approved) calls every function directly. Run by tests/attacks.sh.
set client_min_messages = notice;
select set_config('test.now', '2026-10-13 15:00 America/Chicago', false);
insert into auth.users (id, email, raw_user_meta_data) select ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid,
  case when i = 1 then 'organizer@example.com' else 'p' || i || '@example.com' end, auth.test_invited() from generate_series(1, 6) i;
update profiles set full_name = 'P', waiver_accepted_at = clock(), waiver_version = 2;
insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles where email <> 'p6@example.com';
select make_game('friday', '2026-10-16');
create table public.attack_list as select p.proname,
    (select string_agg('null::' || format_type(t, null), ',') from unnest(p.proargtypes::oid[]) t) args
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype and p.proname <> 'clock';
grant select on public.attack_list to anon, authenticated;

-- Functions that may answer someone who isn't a member. They return only that person's own things.
create function pg_temp.attack(who name, allowed text[]) returns void language plpgsql as $$
declare f record; got text[] := '{}'; begin
  execute format('set local role %I', who);
  for f in select * from attack_list loop
    begin execute format('select public.%I(%s)', f.proname, f.args); got := got || f.proname::text;
    exception when others then null; end;
  end loop;
  reset role;
  if not got <@ allowed then raise exception 'FAILED: % could use %', who,
    (select string_agg(x, ', ') from unnest(got) x where x <> all (allowed)); end if;
  raise notice 'ok - % tried all % functions; only harmless ones answered', who, (select count(*) from attack_list);
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000006', false);
select pg_temp.attack('authenticated', array['drop_out','get_home','invite_status','redeem_invite','my_history','public_config','remove_push']);
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.attack('anon', array['invite_status','public_config']);
