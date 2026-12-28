-- Verification reports: one row per verified content item (wiki section,
-- course lesson, chat answer, tutor answer). Written by the worker's
-- verify_citations job; readable by organization members.

create table public.verification_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null references public.analyses (id) on delete cascade,
  content_kind text not null check (content_kind in ('wiki', 'lesson', 'chat', 'tutor')),
  content_ref text not null,
  status text not null check (status in ('verified', 'partially-supported', 'inferred', 'unresolved')),
  summary jsonb not null default '{}'::jsonb,
  report jsonb not null,
  attempts integer not null default 0,
  corrected boolean not null default false,
  model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (analysis_id, content_kind, content_ref)
);

create index verification_reports_analysis_idx on public.verification_reports (analysis_id, updated_at desc);

revoke all on public.verification_reports from anon, authenticated;
grant select on public.verification_reports to authenticated;
grant all on public.verification_reports to service_role;

create policy "members read their organization's rows" on public.verification_reports
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
