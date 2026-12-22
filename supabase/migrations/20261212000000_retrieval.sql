-- Retrieval chunks: one row per function/method/class/interface/trait plus one
-- module row per file, keyed by path rather than file_id because storeResult
-- deletes and reinserts every file on each run.
--
-- The chunk body is never stored. Only its tsvector, a sha256 of the exact
-- text and the line range are. Source is re-fetched at the analysed commit and
-- hash-checked, so a stale index can never be quoted as current code.

create table public.retrieval_chunks (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  path text not null,
  language text not null,
  chunk_kind text not null check (chunk_kind in ('module', 'symbol')),
  -- Null on module chunks.
  symbol_name text,
  symbol_kind text,
  start_line integer not null,
  end_line integer not null,
  -- sha256 of the exact chunk text, hex. Compared before any source is used.
  content_hash text not null,
  -- Approximate: characters / 4. Only used to pack a budget.
  token_estimate integer not null,
  -- to_tsvector is not immutable, so this cannot be a generated column.
  search tsvector,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (analysis_id, organization_id)
    references public.analyses (id, organization_id) on delete cascade
);

-- One chunk per (file, start, symbol). A module chunk has no symbol_name, and
-- the coalesce keeps nulls comparable.
create unique index retrieval_chunks_range_idx
  on public.retrieval_chunks (analysis_id, path, start_line, coalesce(symbol_name, ''));

create index retrieval_chunks_search_idx on public.retrieval_chunks using gin (search);
create index retrieval_chunks_analysis_idx on public.retrieval_chunks (organization_id, analysis_id);
create index retrieval_chunks_path_idx on public.retrieval_chunks (organization_id, path);

revoke all on public.retrieval_chunks from anon, authenticated;
grant select on public.retrieval_chunks to authenticated;
grant select, insert, delete on public.retrieval_chunks to service_role;

create policy "members read their organization's rows" on public.retrieval_chunks
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

-- Writer RPC: replaces the whole index for one analysis in one transaction, so
-- a re-run never leaves chunks from two source versions behind.
create function public.replace_retrieval_chunks(p_analysis_id uuid, p_chunks jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  expected integer := jsonb_array_length(p_chunks);
  inserted integer;
begin
  delete from public.retrieval_chunks where analysis_id = p_analysis_id;
  insert into public.retrieval_chunks (organization_id, analysis_id, path, language, chunk_kind, symbol_name, symbol_kind, start_line, end_line, content_hash, token_estimate, search)
  select f.organization_id, p_analysis_id, c.path, c.language, c.chunk_kind, c.symbol_name, c.symbol_kind, c.start_line, c.end_line, c.content_hash, c.token_estimate, to_tsvector('simple', c.body)
  from jsonb_to_recordset(p_chunks) as c (
    path text,
    language text,
    chunk_kind text,
    symbol_name text,
    symbol_kind text,
    start_line integer,
    end_line integer,
    content_hash text,
    token_estimate integer,
    body text
  )
  join public.files f on f.analysis_id = p_analysis_id and f.path = c.path and f.skip_reason is null;
  get diagnostics inserted = row_count;
  if inserted <> expected then
    raise exception 'replace_retrieval_chunks: % of % chunks matched stored files for analysis %', inserted, expected, p_analysis_id;
  end if;
  return inserted;
end;
$$;

-- Only the pipeline's writer calls this.
revoke execute on function public.replace_retrieval_chunks(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_retrieval_chunks(uuid, jsonb) to service_role;
