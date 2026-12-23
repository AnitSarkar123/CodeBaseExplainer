-- Chat sessions and messages for the repository-aware agent. Additive; RLS
-- enabled by the existing event trigger, with the same member policy text as
-- every other table.

create table public.chat_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  analysis_id uuid not null,
  title text not null default 'New chat',
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (analysis_id, organization_id)
    references public.analyses (id, organization_id) on delete cascade
);

create index chat_sessions_analysis_idx on public.chat_sessions (organization_id, analysis_id);

revoke all on public.chat_sessions from anon, authenticated;
grant select, insert, update on public.chat_sessions to authenticated;
grant all on public.chat_sessions to service_role;

create policy "members read their organization's rows" on public.chat_sessions
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.chat_sessions
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  session_id uuid not null,
  -- user | assistant | tool
  role text not null check (role in ('user', 'assistant', 'tool')),
  content text not null,
  -- For tool rows: which tool ran and the envelope it returned.
  tool_name text,
  tool_result jsonb,
  -- For assistant rows: validated citations with the commit they were checked against.
  citations jsonb,
  summary boolean not null default false,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (session_id, organization_id)
    references public.chat_sessions (id, organization_id) on delete cascade
);

create index chat_messages_session_idx on public.chat_messages (organization_id, session_id, created_at);

revoke all on public.chat_messages from anon, authenticated;
-- delete backs regenerate: the last user/assistant pair is removed and the
-- turn is run again. Scoped by RLS like every other read.
grant select, insert, delete on public.chat_messages to authenticated;
grant all on public.chat_messages to service_role;

create policy "members read their organization's rows" on public.chat_messages
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "members insert their organization's rows" on public.chat_messages
  for insert to authenticated
  with check (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
