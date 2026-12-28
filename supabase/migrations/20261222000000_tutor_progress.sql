-- Tutor progress: one row per (analysis, learner). RLS makes every row
-- readable and writable only by its owner (the Clerk subject in the JWT) while
-- still requiring the row's organization.

create table public.tutor_progress (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations (id) on delete cascade,
  user_id text not null,
  analysis_id uuid not null references public.analyses (id) on delete cascade,
  level text not null default 'beginner' check (level in ('beginner', 'intermediate', 'advanced')),
  completed_lessons text[] not null default '{}',
  bookmarks text[] not null default '{}',
  quiz_results jsonb not null default '[]'::jsonb,
  weak_concepts text[] not null default '{}',
  updated_at timestamptz not null default now(),
  unique (analysis_id, user_id)
);

create index tutor_progress_analysis_idx on public.tutor_progress (organization_id, analysis_id);

revoke all on public.tutor_progress from anon, authenticated;
grant select, insert, update, delete on public.tutor_progress to authenticated;
grant all on public.tutor_progress to service_role;

create policy "learners read their own progress" on public.tutor_progress
  for select to authenticated
  using (
    user_id = (select auth.jwt() ->> 'sub')
    and organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );

create policy "learners insert their own progress" on public.tutor_progress
  for insert to authenticated
  with check (
    user_id = (select auth.jwt() ->> 'sub')
    and organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );

create policy "learners update their own progress" on public.tutor_progress
  for update to authenticated
  using (
    user_id = (select auth.jwt() ->> 'sub')
    and organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  )
  with check (
    user_id = (select auth.jwt() ->> 'sub')
    and organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );

create policy "learners delete their own progress" on public.tutor_progress
  for delete to authenticated
  using (
    user_id = (select auth.jwt() ->> 'sub')
    and organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))
  );
