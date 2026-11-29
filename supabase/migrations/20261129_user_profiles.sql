-- 20261129 · user_profiles — one row per account: name, e-mail, Gmail ID, verified mobile and the active watchlist.
-- Safe to re-run. RLS: a user reads / writes only their own row; the row is erased by delete_my_data() and cascades with auth.users.
create table if not exists public.user_profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  full_name      text not null default '' check (char_length(full_name) <= 60),
  email          text not null default '',
  gmail_id       text check (gmail_id is null or gmail_id ~* '^[a-z0-9][a-z0-9.+_-]*@(gmail|googlemail)\.com$'),
  phone          text check (phone is null or phone ~ '^\+[1-9][0-9]{7,14}$'),
  phone_verified boolean not null default false,
  watchlist      text[] not null default '{}' check (cardinality(watchlist) <= 500),
  updated_at     timestamptz not null default now()
);
alter table public.user_profiles enable row level security;
drop policy if exists user_profiles_select on public.user_profiles;
drop policy if exists user_profiles_insert on public.user_profiles;
drop policy if exists user_profiles_update on public.user_profiles;
drop policy if exists user_profiles_delete on public.user_profiles;
create policy user_profiles_select on public.user_profiles for select to authenticated using (id = auth.uid());
create policy user_profiles_insert on public.user_profiles for insert to authenticated with check (id = auth.uid());
create policy user_profiles_update on public.user_profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy user_profiles_delete on public.user_profiles for delete to authenticated using (id = auth.uid());
revoke all on public.user_profiles from anon;
grant select, insert, update, delete on public.user_profiles to authenticated;

create or replace function public.user_profiles_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_user_profiles_touch on public.user_profiles;
create trigger trg_user_profiles_touch before update on public.user_profiles for each row execute function public.user_profiles_touch();

-- DPDP erasure now also removes the user_profiles row (the server route then deletes auth.users)
/** DPDP Act 2023 — erasure. Audit entries are kept (legal-obligation / security exception) but are no longer linked to a person once the auth user is removed.
    The auth user itself is removed by the server route (needs the service key). */
create or replace function public.delete_my_data() returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if public.app_role() = 'admin' and (select count(*) from public.user_roles where role = 'admin') <= 1 then raise exception 'you are the last admin — promote someone else first' using errcode = '23514'; end if;
  perform public.audit_write('account.delete', 'user', me::text, '{}'::jsonb);
  delete from public.portfolios where user_id = me;
  delete from public.watchlists where user_id = me;
  delete from public.alert_history where user_id = me;
  delete from public.alert_deliveries where user_id = me;
  delete from public.alert_rules where user_id = me;
  delete from public.push_subscriptions where user_id = me;
  delete from public.preferences where user_id = me;
  delete from public.ai_signoffs where user_id = me;
  delete from public.user_roles where user_id = me;
  delete from public.user_profiles where id = me;
  delete from public.profiles where id = me;
end $$;

grant execute on function public.delete_my_data() to authenticated, service_role;
