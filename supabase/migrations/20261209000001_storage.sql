-- Private buckets for generated artifacts. Nothing is public: a browser gets a
-- short-lived signed URL, and only for a path under its own organization.
--
-- Path convention, enforced by the storage policies below:
--   <clerk organization id>/<analysis id>/<file name>
-- so foldername(name))[1] is the tenant boundary.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('wiki', 'wiki', false, 10485760, array['text/markdown', 'application/json']),
  ('lessons', 'lessons', false, 10485760, array['application/json']),
  ('diagrams', 'diagrams', false, 10485760, array['image/svg+xml', 'application/json']),
  ('exports', 'exports', false, 10485760, array['application/json', 'text/markdown'])
on conflict (id) do nothing;

-- Metadata for what is in the buckets. The object itself is the payload; this
-- table is what lets the UI list artifacts without walking storage.
create table public.artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  bucket text not null check (bucket in ('wiki', 'lessons', 'diagrams', 'exports')),
  path text not null,
  mime_type text not null,
  size_bytes int not null check (size_bytes >= 0),
  metadata jsonb,
  created_at timestamptz not null default now(),
  unique (organization_id, bucket, path),
  -- Same composite-key idiom as the rest of the schema: an artifact cannot be
  -- attached to another organization's analysis.
  foreign key (analysis_id, organization_id)
    references public.analyses (id, organization_id) on delete cascade
);

create index artifacts_org_analysis_idx on public.artifacts (organization_id, analysis_id);
create index artifacts_org_bucket_idx on public.artifacts (organization_id, bucket);

alter table public.artifacts enable row level security;

create policy "members read their organization's artifacts" on public.artifacts
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

-- Rows are written by workers with the service role; a browser never inserts.
revoke all on public.artifacts from anon, authenticated;
grant select, insert, update, delete on public.artifacts to service_role;

create policy "org members read wiki objects" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'wiki'
    and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );

create policy "org members read lesson objects" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'lessons'
    and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );

create policy "org members read diagram objects" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'diagrams'
    and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );

create policy "org members read export objects" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'exports'
    and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );
