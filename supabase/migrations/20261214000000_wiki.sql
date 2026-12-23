-- One generated wiki per analysis; a regenerate replaces the row.

create table public.wiki_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  body text not null,
  model text not null,
  -- Validated citations: [[file:path]] and [[symbol:name]] markers that
  -- resolved to stored files and symbols. Dropped markers are counted, not stored.
  citations jsonb not null default '[]'::jsonb,
  dropped_citations integer not null default 0,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (analysis_id, organization_id)
);

create index wiki_documents_analysis_idx on public.wiki_documents (organization_id, analysis_id);

revoke all on public.wiki_documents from anon, authenticated;
grant select, insert, delete on public.wiki_documents to authenticated;
grant all on public.wiki_documents to service_role;

create policy "members read their organization's rows" on public.wiki_documents
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.wiki_documents
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
