-- Symbols and relationships were created without row-level security or a
-- member read policy: every member query came back empty, so the map's
-- Symbols tab, the chat search tools and the source symbol outline all saw
-- nothing. Same organization-scoped read policy as every other table.

alter table public.symbols enable row level security;
alter table public.relationships enable row level security;

create policy "members read their organization's rows" on public.symbols
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members read their organization's rows" on public.relationships
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

grant select on public.symbols to authenticated;
grant select on public.relationships to authenticated;
