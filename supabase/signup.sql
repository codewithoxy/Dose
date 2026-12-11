-- =====================================================================
-- Dose : Task Engine — sign-up with usernames and invite codes
-- Run this ONCE in Supabase → SQL Editor → New query → Run.
-- Safe to run again. Run schema.sql first (you already did).
--
-- What it adds:
--   1. profiles      one row per user: unique username, optional phone
--   2. invite_codes  codes you hand out; nobody can sign up without one
--   3. check_signup  lets the sign-up form say "username taken" or
--                    "invite code not valid" before creating the account
--   4. two triggers on auth.users that enforce the rules in the database
--
-- Why triggers: your Supabase URL and publishable key are public, so
-- anyone can call Supabase's sign-up directly and skip your form. Checks
-- in app.js are only for friendly messages; the triggers are the real lock.
-- =====================================================================

-- 1. PROFILES ----------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  username    text not null,
  created_at  timestamptz not null default now(),
  constraint profiles_username_format check (username ~ '^[a-z0-9_]{3,20}$')
);
create unique index if not exists profiles_username_key on public.profiles (lower(username));

-- Optional phone number, stored in international format (+919876543210).
-- It is contact info only: nobody checks that the number is real.
alter table public.profiles add column if not exists phone text;
do $$ begin
  alter table public.profiles add constraint profiles_phone_format check (phone is null or phone ~ '^\+[1-9][0-9]{7,14}$');
exception when duplicate_object then null; end $$;

alter table public.profiles enable row level security;
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "edit own phone" on public.profiles;
create policy "edit own phone" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;          -- rows are made by the trigger
grant update (phone) on public.profiles to authenticated;  -- users may change only their phone, not their username

-- 2. INVITE CODES ------------------------------------------------------
create table if not exists public.invite_codes (
  code        text primary key,
  max_uses    int  not null default 3 check (max_uses > 0),
  uses        int  not null default 0,
  active      boolean not null default true,
  expires_at  timestamptz,
  note        text,
  created_at  timestamptz not null default now()
);
alter table public.invite_codes enable row level security;
-- No policies and no grants: the app can never read this table directly.
revoke all on public.invite_codes from anon, authenticated;

-- 3. PRE-CHECK FOR THE SIGN-UP FORM ------------------------------------
-- Returns 'ok', 'bad_username', 'username_taken' or 'bad_code'.
create or replace function public.check_signup(p_code text, p_username text)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare c public.invite_codes;
begin
  if p_username is null or lower(trim(p_username)) !~ '^[a-z0-9_]{3,20}$' then return 'bad_username'; end if;
  if exists (select 1 from public.profiles where lower(username) = lower(trim(p_username))) then return 'username_taken'; end if;
  select * into c from public.invite_codes where code = upper(trim(coalesce(p_code, '')));
  if not found or not c.active or c.uses >= c.max_uses
     or (c.expires_at is not null and c.expires_at < now()) then return 'bad_code'; end if;
  return 'ok';
end $$;
revoke all on function public.check_signup(text, text) from public;
grant execute on function public.check_signup(text, text) to anon, authenticated;

-- 4. THE LOCK: TRIGGERS ON auth.users ----------------------------------
-- Before a new account is saved: check the invite code and username,
-- count one use of the code, and remove the code from the stored metadata.
create or replace function public.dose_before_signup()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_code text; v_user text; c public.invite_codes;
begin
  v_code := upper(trim(coalesce(new.raw_user_meta_data ->> 'invite_code', '')));
  v_user := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if v_user !~ '^[a-z0-9_]{3,20}$' then raise exception 'DOSE: username must be 3-20 letters, numbers or _'; end if;
  if exists (select 1 from public.profiles where lower(username) = v_user) then raise exception 'DOSE: username taken'; end if;
  select * into c from public.invite_codes where code = v_code for update;
  if not found or not c.active or c.uses >= c.max_uses
     or (c.expires_at is not null and c.expires_at < now()) then raise exception 'DOSE: invite code not valid'; end if;
  update public.invite_codes set uses = uses + 1 where code = v_code;
  -- hand the optional phone to the after-trigger (same transaction)
  perform set_config('dose.signup_phone', coalesce(new.raw_user_meta_data ->> 'phone', ''), true);
  -- keep the invite code and phone out of the account metadata; the phone goes to profiles
  new.raw_user_meta_data := (coalesce(new.raw_user_meta_data, '{}'::jsonb) - 'invite_code' - 'phone') || jsonb_build_object('username', v_user);
  return new;
end $$;

-- After the account is saved: create its profile row.
create or replace function public.dose_after_signup()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_phone text;
begin
  v_phone := nullif(current_setting('dose.signup_phone', true), '');
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then v_phone := null; end if;  -- bad format: just don't save it
  insert into public.profiles (id, username, phone)
  values (new.id, lower(new.raw_user_meta_data ->> 'username'), v_phone)
  on conflict (id) do nothing;
  perform set_config('dose.signup_phone', '', true);
  return new;
end $$;

drop trigger if exists dose_before_signup on auth.users;
create trigger dose_before_signup before insert on auth.users
  for each row execute function public.dose_before_signup();

drop trigger if exists dose_after_signup on auth.users;
create trigger dose_after_signup after insert on auth.users
  for each row execute function public.dose_after_signup();

-- 5. GIVE EXISTING ACCOUNTS A USERNAME ---------------------------------
-- Accounts made before today (yours) get a username from their email,
-- e.g. ayush.pandey@gmail.com -> ayush_pandey. Change it with the SQL in
-- the setup guide if you want another one.
with base as (
  select u.id, u.created_at,
         left(regexp_replace(lower(split_part(u.email, '@', 1)), '[^a-z0-9_]', '_', 'g'), 16) as name
  from auth.users u
  where not exists (select 1 from public.profiles p where p.id = u.id)
), named as (
  select id, created_at,
         case when length(name) < 3 then rpad(name, 3, '_') else name end as name
  from base
), numbered as (
  select id, name,
         row_number() over (partition by name order by created_at) as n,
         count(*)     over (partition by name) as total
  from named
)
insert into public.profiles (id, username)
select id, case when total > 1 then name || '_' || n else name end
from numbered
on conflict do nothing;

-- Done. Next: create an invite code (see the setup guide):
--   insert into public.invite_codes (max_uses, note, code)
--   values (2, 'friends', upper(encode(extensions.gen_random_bytes(5), 'hex')))
--   returning code;
