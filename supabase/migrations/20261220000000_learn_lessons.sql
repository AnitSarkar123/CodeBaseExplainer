-- Visual Learn: generated step-through lessons for one analysis. One row per
-- lesson; nodes/edges/steps are the validated lesson graph (see lib/learn).
-- A regeneration replaces the analysis's rows.

create table public.learn_lessons (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null references public.analyses (id) on delete cascade,
  position integer not null,
  slug text not null,
  module text not null,
  title text not null,
  summary text not null,
  minutes integer not null default 4,
  nodes jsonb not null default '[]'::jsonb,
  edges jsonb not null default '[]'::jsonb,
  steps jsonb not null default '[]'::jsonb,
  code_path text not null,
  code_language text not null,
  code_source text not null,
  model text not null,
  created_at timestamptz not null default now(),
  unique (analysis_id, organization_id, slug)
);

create index learn_lessons_analysis_idx on public.learn_lessons (organization_id, analysis_id);

revoke all on public.learn_lessons from anon, authenticated;
grant select, insert, delete on public.learn_lessons to authenticated;
grant all on public.learn_lessons to service_role;

create policy "members read their organization's rows" on public.learn_lessons
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.learn_lessons
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members delete their organization's rows" on public.learn_lessons
  for delete to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
