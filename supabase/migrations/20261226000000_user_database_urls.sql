-- Bring-your-own-database: one encrypted connection string per signed-in user.
-- Service-role only, like user_ai_credentials: ciphertext never reaches a browser.

create table public.user_database_urls (
  user_id text primary key,
  url_ciphertext text not null,
  url_last4 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

revoke all on public.user_database_urls from anon, authenticated;
grant all on public.user_database_urls to service_role;
