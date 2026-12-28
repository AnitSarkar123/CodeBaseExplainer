-- Phase 20: repository courses. An outline is one row per analysis; every
-- lesson of that outline is a row whose status moves planned → generated →
-- verified (or rejected), with the validated lesson document in content.

create table public.course_outlines (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null references public.analyses (id) on delete cascade,
  mode text not null check (mode in ('standard', 'deep', 'exhaustive')),
  outline jsonb not null,
  model text not null,
  content_hash text not null,
  created_at timestamptz not null default now(),
  unique (analysis_id, organization_id)
);

create table public.course_lessons (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null references public.analyses (id) on delete cascade,
  lesson_id text not null,
  module_id text not null,
  position integer not null,
  status text not null default 'planned' check (status in ('planned', 'generated', 'verified', 'rejected')),
  content jsonb,
  model text,
  content_hash text,
  findings jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (analysis_id, lesson_id)
);

create index course_lessons_analysis_idx on public.course_lessons (organization_id, analysis_id);

revoke all on public.course_outlines from anon, authenticated;
grant select, insert, delete on public.course_outlines to authenticated;
grant all on public.course_outlines to service_role;

revoke all on public.course_lessons from anon, authenticated;
grant select, insert, delete on public.course_lessons to authenticated;
grant all on public.course_lessons to service_role;

create policy "members read their organization's rows" on public.course_outlines
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.course_outlines
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members delete their organization's rows" on public.course_outlines
  for delete to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members read their organization's rows" on public.course_lessons
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.course_lessons
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members delete their organization's rows" on public.course_lessons
  for delete to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
