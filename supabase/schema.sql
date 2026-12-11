-- Dose : Task Engine — database setup.
-- Run this in Supabase: Dashboard > SQL Editor > New query > paste all > Run.
-- Safe to run again, and safe to run on top of the first version: every step
-- checks whether it was already done.

-- =====================================================================
-- 1) ROUTINES: rules for repeating tasks ("every weekday", "every week")
--    The app reads these and adds a real task row for each matching day,
--    7 days ahead. generated_until remembers how far it has already gone,
--    so a copy you delete is never re-created.
-- =====================================================================
create table if not exists public.routines (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title           text not null check (char_length(title) between 1 and 200),
  description     text not null default '' check (char_length(description) <= 2000),
  priority        smallint not null default 2 check (priority between 1 and 3),
  category        text check (category in ('work', 'study', 'personal', 'health')),
  estimate_min    smallint check (estimate_min between 5 and 600),
  due_time        time,
  repeat          text not null check (repeat in ('daily', 'weekdays', 'weekly')),
  weekday         smallint not null default 0 check (weekday between 0 and 6),  -- 0 = Sunday, for 'weekly'
  start_day       date not null,
  generated_until date,
  active          boolean not null default true,
  created_at      timestamptz not null default now()
);

-- =====================================================================
-- 2) TASKS: one row = one task on one day.
-- =====================================================================
create table if not exists public.tasks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 200),
  description text not null default '' check (char_length(description) <= 2000),
  priority    smallint not null default 2 check (priority between 1 and 3),  -- 1 High, 2 Medium, 3 Low
  day         date not null,
  done        boolean not null default false,
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- New columns (added in version 2). "if not exists" makes this safe to re-run.
alter table public.tasks add column if not exists category     text check (category in ('work', 'study', 'personal', 'health'));
alter table public.tasks add column if not exists estimate_min smallint check (estimate_min between 5 and 600);
alter table public.tasks add column if not exists due_time     time;
alter table public.tasks add column if not exists series_id    uuid references public.routines (id) on delete set null;

-- One copy of a routine per day, even if two devices generate at the same moment.
-- (Normal tasks have series_id = null, and Postgres treats nulls as all different,
--  so this never blocks them.)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_series_day_key') then
    alter table public.tasks add constraint tasks_series_day_key unique (series_id, day);
  end if;
end $$;

create index if not exists tasks_user_day_idx on public.tasks (user_id, day);

-- =====================================================================
-- 3) Keep updated_at correct on every edit.
-- =====================================================================
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists tasks_set_updated_at on public.tasks;
create trigger tasks_set_updated_at before update on public.tasks
for each row execute function public.set_updated_at();

-- =====================================================================
-- 4) Row Level Security: each signed-in user only ever sees their own rows.
--    The key in config.js is public; these rules are what protect your data.
-- =====================================================================
alter table public.tasks    enable row level security;
alter table public.routines enable row level security;

drop policy if exists "read own tasks"   on public.tasks;
drop policy if exists "add own tasks"    on public.tasks;
drop policy if exists "edit own tasks"   on public.tasks;
drop policy if exists "delete own tasks" on public.tasks;
create policy "read own tasks"   on public.tasks for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own tasks"    on public.tasks for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "edit own tasks"   on public.tasks for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own tasks" on public.tasks for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "read own routines"   on public.routines;
drop policy if exists "add own routines"    on public.routines;
drop policy if exists "edit own routines"   on public.routines;
drop policy if exists "delete own routines" on public.routines;
create policy "read own routines"   on public.routines for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own routines"    on public.routines for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "edit own routines"   on public.routines for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own routines" on public.routines for delete to authenticated using ((select auth.uid()) = user_id);

-- =====================================================================
-- 5) Grants: new Supabase projects don't expose tables to the API by default.
--    Signed-in users get access (RLS above still limits them to their own rows).
-- =====================================================================
revoke all on public.tasks    from anon;
revoke all on public.routines from anon;
grant select, insert, update, delete on public.tasks    to authenticated;
grant select, insert, update, delete on public.routines to authenticated;

-- =====================================================================
-- 6) Realtime: push task changes to your other open devices.
-- =====================================================================
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks') then
    alter publication supabase_realtime add table public.tasks;
  end if;
end $$;
