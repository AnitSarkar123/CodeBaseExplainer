-- Symbol-level code intelligence: symbols and relationships extracted by the
-- multilingual parser. Both are children of files (cascading on file delete)
-- and carry organization_id for RLS.

create type public.relationship_resolution as enum (
  'resolved', 'possible', 'ambiguous', 'external', 'unresolved'
);

create table public.symbols (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  file_id uuid not null,
  kind text not null,
  language text not null,
  qualified_name text not null,
  name text not null,
  source_range jsonb not null,
  exported boolean not null,
  -- Why the parser believes this symbol exists; the contract requires it on
  -- every symbol, so dropping it here would make a round trip lossy.
  evidence jsonb not null default '[]'::jsonb,
  signature text,
  doc_comment text,
  metadata jsonb not null default '{}',
  unique (id, organization_id),
  unique (analysis_id, file_id, qualified_name),
  foreign key (analysis_id, organization_id)
    references public.analyses (id, organization_id) on delete cascade,
  foreign key (file_id, organization_id)
    references public.files (id, organization_id) on delete cascade
);

create table public.relationships (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  file_id uuid not null,
  kind text not null,
  language text not null,
  from_kind text not null,
  from_qualified_name text not null,
  to_kind text not null,
  -- Null when the relationship resolves to nothing (an unresolved import).
  to_qualified_name text,
  source_range jsonb not null,
  resolution_status public.relationship_resolution not null,
  evidence text not null,
  metadata jsonb not null default '{}',
  unique (id, organization_id),
  foreign key (analysis_id, organization_id)
    references public.analyses (id, organization_id) on delete cascade,
  foreign key (file_id, organization_id)
    references public.files (id, organization_id) on delete cascade
);

-- Writer RPCs: called only by the pipeline's service-role writer.
-- Input arrives keyed by file path; we join to stored files and abort on mismatch.

create function public.insert_symbols(p_analysis_id uuid, p_symbols jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  expected integer := jsonb_array_length(p_symbols);
  inserted integer;
begin
  insert into public.symbols (organization_id, analysis_id, file_id, kind, language, qualified_name, name, source_range, exported, evidence, signature, doc_comment, metadata)
  select f.organization_id, p_analysis_id, f.id, s.kind, s.language, s.qualified_name, s.name, s.source_range, s.exported, coalesce(s.evidence, '[]'::jsonb), s.signature, s.doc_comment, coalesce(s.metadata, '{}'::jsonb)
  from jsonb_to_recordset(p_symbols) as s (
    file text,
    kind text,
    language text,
    qualified_name text,
    name text,
    source_range jsonb,
    exported boolean,
    evidence jsonb,
    signature text,
    doc_comment text,
    metadata jsonb
  )
  join public.files f on f.analysis_id = p_analysis_id and f.path = s.file and f.skip_reason is null;
  get diagnostics inserted = row_count;
  if inserted <> expected then
    raise exception 'insert_symbols: % of % symbols matched stored files for analysis %', inserted, expected, p_analysis_id;
  end if;
  return inserted;
end;
$$;

create function public.insert_relationships(p_analysis_id uuid, p_relationships jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  expected integer := jsonb_array_length(p_relationships);
  inserted integer;
begin
  insert into public.relationships (organization_id, analysis_id, file_id, kind, language, from_kind, from_qualified_name, to_kind, to_qualified_name, source_range, resolution_status, evidence, metadata)
  select f.organization_id, p_analysis_id, f.id, r.kind, r.language, r.from_kind, r.from_qualified_name, r.to_kind, r.to_qualified_name, r.source_range, r.resolution_status, r.evidence, coalesce(r.metadata, '{}'::jsonb)
  from jsonb_to_recordset(p_relationships) as r (
    file text,
    kind text,
    language text,
    from_kind text,
    from_qualified_name text,
    to_kind text,
    to_qualified_name text,
    source_range jsonb,
    resolution_status public.relationship_resolution,
    evidence text,
    metadata jsonb
  )
  join public.files f on f.analysis_id = p_analysis_id and f.path = r.file and f.skip_reason is null;
  get diagnostics inserted = row_count;
  if inserted <> expected then
    raise exception 'insert_relationships: % of % relationships matched stored files for analysis %', inserted, expected, p_analysis_id;
  end if;
  return inserted;
end;
$$;

-- Only the pipeline's writer calls these.
revoke execute on function public.insert_symbols(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.insert_symbols(uuid, jsonb) to service_role;
revoke execute on function public.insert_relationships(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.insert_relationships(uuid, jsonb) to service_role;

-- Indexes: lead with organization_id for policy predicate and common query patterns.
create index on public.symbols (organization_id, analysis_id);
create index on public.symbols (organization_id, file_id);
create index on public.symbols (organization_id, qualified_name);
create index on public.relationships (organization_id, analysis_id);
create index on public.relationships (organization_id, file_id);
create index on public.relationships (organization_id, analysis_id, kind);