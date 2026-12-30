-- Bring-your-own Neon API key: lets a user create a dedicated Neon project in
-- their own account from the settings page. Service-role only, encrypted.

create table public.user_neon_keys (
  user_id text primary key,
  api_key_ciphertext text not null,
  key_last4 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

revoke all on public.user_neon_keys from anon, authenticated;
grant all on public.user_neon_keys to service_role;
