-- Bring-your-own-key: one encrypted provider credential per signed-in user.
-- No member policies: the table is service-role only so ciphertext never
-- reaches a browser; the server reads it after Clerk authentication.

create table public.user_ai_credentials (
  user_id text primary key,
  api_key_ciphertext text not null,
  key_last4 text,
  base_url text,
  model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

revoke all on public.user_ai_credentials from anon, authenticated;
grant all on public.user_ai_credentials to service_role;
