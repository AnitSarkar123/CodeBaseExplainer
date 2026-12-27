-- Phase 17: sections, not one document. One row per section keyed
-- (analysis_id, section_path); content-addressed on its evidence bundle, so
-- unchanged evidence reuses the stored section instead of a model call.

create table public.wiki_sections (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  -- "subsystem:lib/parser" for a clustered directory, "root:<name>" for a
  -- synthesis section, "diagram:<name>" for a generated Mermaid diagram.
  section_path text not null,
  kind text not null check (kind in ('subsystem', 'synthesis', 'diagram')),
  title text not null,
  body text not null,
  model text not null,
  -- sha256 over the evidence bundle this section was generated from. A
  -- re-run that computes the same hash reuses the row; a different hash
  -- re-enqueues it.
  content_hash text not null,
  citations jsonb not null default '[]'::jsonb,
  dropped_citations integer not null default 0,
  -- unverified: citation check only. passed: verifyModel approved every
  -- [source] claim. corrected: one regeneration after findings. flagged:
  -- failed claims stand marked in the body.
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'passed', 'corrected', 'flagged')),
  -- The verifier's findings for a section that was flagged or corrected.
  failed_claims jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (analysis_id, organization_id, section_path)
);

create index wiki_sections_analysis_idx on public.wiki_sections (organization_id, analysis_id);

revoke all on public.wiki_sections from anon, authenticated;
grant select, insert, delete on public.wiki_sections to authenticated;
grant all on public.wiki_sections to service_role;

create policy "members read their organization's rows" on public.wiki_sections
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.wiki_sections
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members delete their organization's rows" on public.wiki_sections
  for delete to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

-- One metrics row per generated run; a regenerate replaces it. Tokens are
-- what the AI client reported, split by cache hit or not. run_key is the
-- idempotency nonce for the run's jobs: re-POSTing a still-running run
-- deduplicates against it, a finished run gets a fresh one.
create table public.wiki_generation_metrics (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  run_key text not null,
  mode text not null check (mode in ('quick', 'standard', 'deep', 'exhaustive')),
  sections_generated integer not null default 0,
  -- Templates whose evidence existed; coverage is generated / relevant.
  relevant_templates integer not null default 0,
  cache_hits integer not null default 0,
  verification_passed integer not null default 0,
  verification_failed integer not null default 0,
  dropped_citations integer not null default 0,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  wall_time_ms integer not null default 0,
  created_at timestamptz not null default now(),
  unique (analysis_id, organization_id)
);

revoke all on public.wiki_generation_metrics from anon, authenticated;
grant select, insert, delete on public.wiki_generation_metrics to authenticated;
grant all on public.wiki_generation_metrics to service_role;

create policy "members read their organization's rows" on public.wiki_generation_metrics
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.wiki_generation_metrics
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members delete their organization's rows" on public.wiki_generation_metrics
  for delete to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

-- Section jobs add their contribution to the run's row. The arithmetic happens
-- in the database so two workers finishing together cannot lose a count.
create function public.bump_wiki_metrics(
  p_analysis_id uuid,
  p_organization_id text,
  p_prompt_tokens int,
  p_completion_tokens int,
  p_dropped_citations int,
  p_verification_passed int,
  p_verification_failed int,
  p_wall_time_ms int
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.wiki_generation_metrics m
  set prompt_tokens = m.prompt_tokens + greatest(p_prompt_tokens, 0),
      completion_tokens = m.completion_tokens + greatest(p_completion_tokens, 0),
      dropped_citations = m.dropped_citations + greatest(p_dropped_citations, 0),
      verification_passed = m.verification_passed + greatest(p_verification_passed, 0),
      verification_failed = m.verification_failed + greatest(p_verification_failed, 0),
      wall_time_ms = m.wall_time_ms + greatest(p_wall_time_ms, 0)
  where m.analysis_id = p_analysis_id
    and m.organization_id = p_organization_id;
$$;

revoke execute on function public.bump_wiki_metrics(uuid, text, int, int, int, int, int, int)
  from public, anon, authenticated;
grant execute on function public.bump_wiki_metrics(uuid, text, int, int, int, int, int, int)
  to service_role;
