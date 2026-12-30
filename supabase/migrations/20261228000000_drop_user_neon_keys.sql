-- The Neon API key lives in the deployment's environment only; the per-user
-- table added for BYO Neon keys is no longer used.

drop table if exists public.user_neon_keys;
