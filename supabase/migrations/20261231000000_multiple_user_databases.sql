-- Several databases per learner, one active at a time. The existing single row
-- per user becomes that learner's active database. Additive apart from the
-- primary key moving from user_id to the new id column.

alter table public.user_database_urls drop constraint if exists user_database_urls_pkey;
alter table public.user_database_urls add column if not exists id uuid not null default gen_random_uuid();
alter table public.user_database_urls add column if not exists label text;
alter table public.user_database_urls add column if not exists host text;
alter table public.user_database_urls add column if not exists active boolean not null default false;
alter table public.user_database_urls add constraint user_database_urls_pkey primary key (id);

update public.user_database_urls set active = true where active = false;

create unique index if not exists user_database_urls_one_active on public.user_database_urls (user_id) where active;
create index if not exists user_database_urls_user_idx on public.user_database_urls (user_id);
