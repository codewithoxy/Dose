-- =====================================================================
-- Dose : Task Engine — make the invite code OPTIONAL
-- Run this ONCE in Supabase → SQL Editor → New query → Run.
-- Safe to run again. Needs signup.sql to have been run before (you did).
--
-- What changes:
--   * People can create an account without an invite code.
--   * If they DO type a code, it must still be valid, and it is counted.
--   * An account created without a username (for example "Add user" in
--     the Supabase dashboard) gets one from its email instead of failing.
--
-- What stays the same: usernames are unique, emails must be confirmed,
-- and Row Level Security keeps every account's tasks private.
--
-- To go back to invite-only later, run signup.sql's older copy from
-- your GitHub history, or ask Claude for the "invite only" script.
-- =====================================================================

-- Username from an email, used when an account arrives without one
-- (for example "Add user" in the Supabase dashboard): ayush.pandey@x.com -> ayush_pandey,
-- with a number added if that name is taken.
create or replace function public.dose_username_from_email(p_email text)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare base text; cand text; n int := 1;
begin
  base := left(regexp_replace(lower(split_part(coalesce(p_email, ''), '@', 1)), '[^a-z0-9_]', '_', 'g'), 15);
  if length(base) < 3 then base := rpad(coalesce(nullif(base, ''), 'user'), 3, '_'); end if;
  cand := base;
  while exists (select 1 from public.profiles where lower(username) = cand) loop
    n := n + 1; cand := left(base, 20 - length(n::text) - 1) || '_' || n;
  end loop;
  return cand;
end $$;
revoke all on function public.dose_username_from_email(text) from public, anon, authenticated;

-- PRE-CHECK FOR THE SIGN-UP FORM
-- Returns 'ok', 'bad_username', 'username_taken' or 'bad_code'.
-- The invite code is optional: empty is fine, but a code that is typed must be valid.
create or replace function public.check_signup(p_code text, p_username text)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare c public.invite_codes; v_code text := upper(trim(coalesce(p_code, '')));
begin
  if p_username is null or lower(trim(p_username)) !~ '^[a-z0-9_]{3,20}$' then return 'bad_username'; end if;
  if exists (select 1 from public.profiles where lower(username) = lower(trim(p_username))) then return 'username_taken'; end if;
  if v_code <> '' then
    select * into c from public.invite_codes where code = v_code;
    if not found or not c.active or c.uses >= c.max_uses
       or (c.expires_at is not null and c.expires_at < now()) then return 'bad_code'; end if;
  end if;
  return 'ok';
end $$;
revoke all on function public.check_signup(text, text) from public;
grant execute on function public.check_signup(text, text) to anon, authenticated;

-- THE RULES: TRIGGER ON auth.users
-- Before a new account is saved: check the username (or make one from the email),
-- check and count the invite code if one was given, and keep the code out of the stored metadata.
create or replace function public.dose_before_signup()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_code text; v_user text; c public.invite_codes;
begin
  v_code := upper(trim(coalesce(new.raw_user_meta_data ->> 'invite_code', '')));
  v_user := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  if v_user = '' then
    v_user := public.dose_username_from_email(new.email);   -- e.g. made in the dashboard
  else
    if v_user !~ '^[a-z0-9_]{3,20}$' then raise exception 'DOSE: username must be 3-20 letters, numbers or _'; end if;
    if exists (select 1 from public.profiles where lower(username) = v_user) then raise exception 'DOSE: username taken'; end if;
  end if;
  if v_code <> '' then
    select * into c from public.invite_codes where code = v_code for update;
    if not found or not c.active or c.uses >= c.max_uses
       or (c.expires_at is not null and c.expires_at < now()) then raise exception 'DOSE: invite code not valid'; end if;
    update public.invite_codes set uses = uses + 1 where code = v_code;
  end if;
  -- hand the optional phone to the after-trigger (same transaction)
  perform set_config('dose.signup_phone', coalesce(new.raw_user_meta_data ->> 'phone', ''), true);
  -- keep the invite code and phone out of the account metadata; the phone goes to profiles
  new.raw_user_meta_data := (coalesce(new.raw_user_meta_data, '{}'::jsonb) - 'invite_code' - 'phone') || jsonb_build_object('username', v_user);
  return new;
end $$;

-- Done. Nothing else to change: the triggers already call these functions.
