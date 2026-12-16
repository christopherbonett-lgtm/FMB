-- Flanco Maintenance Board — Supabase setup.
-- Run once in your Supabase project: SQL Editor → New query → paste → Run.
-- The board writes through a serverless function that enforces the save passcode,
-- so anon full access on this one table/bucket is intentional and safe for this tool.

-- 1) Shared board state: one row per entry.
create table if not exists public.fmb_state (
  key        text primary key,
  val        jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.fmb_state enable row level security;
drop policy if exists fmb_state_all on public.fmb_state;
create policy fmb_state_all on public.fmb_state for all to anon using (true) with check (true);

-- 2) Public bucket for uploaded documents (pre-starts, service sheets, etc.).
insert into storage.buckets (id, name, public)
values ('fmb-docs', 'fmb-docs', true)
on conflict (id) do update set public = true;

drop policy if exists "fmb docs anon read" on storage.objects;
create policy "fmb docs anon read" on storage.objects
  for select to anon using (bucket_id = 'fmb-docs');

drop policy if exists "fmb docs anon write" on storage.objects;
create policy "fmb docs anon write" on storage.objects
  for insert to anon with check (bucket_id = 'fmb-docs');
