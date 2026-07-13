-- Run this once in Supabase: Project -> SQL Editor -> New query -> paste -> Run.
-- Then also create a Storage bucket named "sound-map" and mark it Public
-- (Storage -> New bucket -> name "sound-map" -> Public bucket: on).

create table if not exists public.sounds (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  label text,
  tags text[] not null default '{}',
  lat double precision not null,
  lng double precision not null,
  audio_url text not null,
  sonogram_url text not null,
  photo_url text,
  path_id uuid,
  path_seq integer
);

alter table public.sounds enable row level security;

create policy "Anyone can read sounds"
  on public.sounds for select
  to anon
  using (true);

create policy "Anyone can add sounds"
  on public.sounds for insert
  to anon
  with check (true);

-- Storage policies for the "sound-map" bucket (anonymous read + upload).
create policy "Public read for sound-map bucket"
  on storage.objects for select
  to anon
  using (bucket_id = 'sound-map');

create policy "Anyone can upload to sound-map bucket"
  on storage.objects for insert
  to anon
  with check (bucket_id = 'sound-map');

-- Enables realtime updates so new pins appear live on everyone's map.
alter publication supabase_realtime add table public.sounds;

-- ─────────────────────────────────────────────────────────────
-- MIGRATION: only needed if you already ran the block above once
-- before "listening paths" existed. Safe to run again either way.
-- ─────────────────────────────────────────────────────────────
alter table public.sounds add column if not exists path_id uuid;
alter table public.sounds add column if not exists path_seq integer;
