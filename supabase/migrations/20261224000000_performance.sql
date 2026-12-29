-- Performance & operations: indexes for the hot read paths, an organization
-- resource report for the dashboard, and a bounded retention/prune function.
-- Everything is additive and safe to re-run.

create index if not exists files_analysis_path_idx on public.files (analysis_id, path);
create index if not exists files_analysis_code_idx on public.files (analysis_id) where skip_reason is null;
create index if not exists symbols_analysis_name_idx on public.symbols (analysis_id, name);
create index if not exists symbols_analysis_file_idx on public.symbols (analysis_id, file_id);
create index if not exists relationships_analysis_status_idx on public.relationships (analysis_id, resolution_status, kind);
create index if not exists analyses_project_status_idx on public.analyses (project_id, status, created_at desc);
create index if not exists queue_jobs_meta_analysis_type_status_idx on public.queue_jobs_meta (analysis_id, job_type, status);
create index if not exists queue_jobs_meta_prune_idx on public.queue_jobs_meta (created_at) where status in ('completed', 'failed', 'dead_letter', 'cancelled');
create index if not exists artifacts_analysis_idx on public.artifacts (analysis_id);
create index if not exists verification_reports_org_idx on public.verification_reports (organization_id, updated_at desc);

-- Actual usage for one organization: database size, artifact bytes, AI tokens,
-- queue state and analysis counts. Callable by members of that organization
-- (and by the service role).
create or replace function public.resource_report(p_organization_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_org text := coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id');
  result jsonb;
begin
  if caller_org is not null and caller_org <> p_organization_id then
    raise exception 'not a member of this organization';
  end if;
  select jsonb_build_object(
    'database', jsonb_build_object(
      'sizeBytes', pg_catalog.pg_database_size(pg_catalog.current_database()),
      'limitBytes', 524288000,
      'rows', jsonb_build_object(
        'analyses', (select count(*) from public.analyses where organization_id = p_organization_id),
        'files', (select count(*) from public.files where organization_id = p_organization_id),
        'symbols', (select count(*) from public.symbols where organization_id = p_organization_id),
        'relationships', (select count(*) from public.relationships where organization_id = p_organization_id),
        'wikiSections', (select count(*) from public.wiki_sections where organization_id = p_organization_id),
        'lessons', (select count(*) from public.course_lessons where organization_id = p_organization_id),
        'chatMessages', (select count(*) from public.chat_messages where organization_id = p_organization_id),
        'verificationReports', (select count(*) from public.verification_reports where organization_id = p_organization_id)
      )
    ),
    'artifacts', jsonb_build_object(
      'count', (select count(*) from public.artifacts where organization_id = p_organization_id),
      'totalBytes', coalesce((select sum(size_bytes) from public.artifacts where organization_id = p_organization_id), 0),
      'limitBytes', 1073741824,
      'byBucket', coalesce((
        select jsonb_object_agg(bucket, bytes) from (
          select bucket, sum(size_bytes) as bytes from public.artifacts
          where organization_id = p_organization_id group by bucket
        ) b
      ), '{}'::jsonb)
    ),
    'tokens', jsonb_build_object(
      'today', coalesce((
        select jsonb_object_agg(provider, tokens) from public.ai_token_usage where day = current_date
      ), '{}'::jsonb),
      'last7Days', coalesce((select sum(tokens) from public.ai_token_usage where day >= current_date - 6), 0)
    ),
    'queue', coalesce((
      select jsonb_object_agg(status, c) from (
        select status, count(*) as c from public.queue_jobs_meta
        where organization_id = p_organization_id group by status
      ) q
    ), '{}'::jsonb),
    'jobsLast24h', (select count(*) from public.queue_jobs_meta where organization_id = p_organization_id and created_at > now() - interval '24 hours'),
    'analyses', coalesce((
      select jsonb_object_agg(status, c) from (
        select status, count(*) as c from public.analyses
        where organization_id = p_organization_id group by status
      ) a
    ), '{}'::jsonb),
    'generatedAt', now()
  ) into result;
  return result;
end;
$$;

revoke all on function public.resource_report(text) from public, anon;
grant execute on function public.resource_report(text) to authenticated, service_role;

-- Retention: drop finished queue history older than p_days. Service role only
-- (run from cron or a script). Returns how many rows were removed.
create or replace function public.prune_operational_data(p_days int default 30)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz := now() - make_interval(days => greatest(p_days, 1));
  removed_jobs int;
  removed_reports int;
begin
  delete from public.queue_jobs_meta
  where status in ('completed', 'failed', 'dead_letter', 'cancelled')
    and created_at < cutoff;
  get diagnostics removed_jobs = row_count;

  delete from public.verification_reports where updated_at < cutoff;
  get diagnostics removed_reports = row_count;

  return jsonb_build_object('cutoff', cutoff, 'queueJobs', removed_jobs, 'verificationReports', removed_reports);
end;
$$;

revoke all on function public.prune_operational_data(int) from public, anon, authenticated;
grant execute on function public.prune_operational_data(int) to service_role;
