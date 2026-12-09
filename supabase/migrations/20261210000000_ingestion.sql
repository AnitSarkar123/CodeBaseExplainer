alter table public.analyses
  add column ref_name text not null default 'HEAD',
  add column ref_type text not null default 'branch'
    check (ref_type in ('branch', 'tag', 'commit')),
  add column estimated_repo_bytes bigint,
  add column ingestion_state jsonb;

create unique index analyses_project_ref_idx
  on public.analyses (project_id, ref_name);
