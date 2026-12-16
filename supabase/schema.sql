-- DroidDeck (web-android) schema.
-- Apply in the Supabase SQL editor or with the Supabase integration query tool.
-- Only public client keys are used by the app. Row-level security keeps each
-- user's rows and snapshot objects private.

create extension if not exists pgcrypto;

create table if not exists public.webdroid_snapshots (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  size_bytes bigint not null check (size_bytes > 0),
  chunk_count integer not null check (chunk_count > 0),
  is_latest boolean not null default true,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists webdroid_snapshots_user_created_idx
  on public.webdroid_snapshots (user_id, created_at desc);

alter table public.webdroid_snapshots enable row level security;
grant select, insert, update, delete on public.webdroid_snapshots to authenticated;

drop policy if exists "webdroid_snapshots_select_own" on public.webdroid_snapshots;
create policy "webdroid_snapshots_select_own"
  on public.webdroid_snapshots for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "webdroid_snapshots_insert_own" on public.webdroid_snapshots;
create policy "webdroid_snapshots_insert_own"
  on public.webdroid_snapshots for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "webdroid_snapshots_update_own" on public.webdroid_snapshots;
create policy "webdroid_snapshots_update_own"
  on public.webdroid_snapshots for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "webdroid_snapshots_delete_own" on public.webdroid_snapshots;
create policy "webdroid_snapshots_delete_own"
  on public.webdroid_snapshots for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Private bucket. 50 MiB is the Free-plan object limit; the app uploads
-- raw snapshots in 40 MiB parts so they fit on every plan.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('webdroid-snapshots', 'webdroid-snapshots', false, 52428800, array['application/octet-stream', 'application/gzip'])
on conflict (id) do update
  set public = false,
      file_size_limit = 52428800,
      allowed_mime_types = array['application/octet-stream', 'application/gzip'];

drop policy if exists "webdroid_objects_select_own" on storage.objects;
create policy "webdroid_objects_select_own"
  on storage.objects for select to authenticated
  using (bucket_id = 'webdroid-snapshots' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "webdroid_objects_insert_own" on storage.objects;
create policy "webdroid_objects_insert_own"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'webdroid-snapshots' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "webdroid_objects_update_own" on storage.objects;
create policy "webdroid_objects_update_own"
  on storage.objects for update to authenticated
  using (bucket_id = 'webdroid-snapshots' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'webdroid-snapshots' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "webdroid_objects_delete_own" on storage.objects;
create policy "webdroid_objects_delete_own"
  on storage.objects for delete to authenticated
  using (bucket_id = 'webdroid-snapshots' and (storage.foldername(name))[1] = (select auth.uid())::text);
