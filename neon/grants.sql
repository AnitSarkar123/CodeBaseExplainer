-- Supabase grants new public tables to anon/authenticated/service_role by
-- default; Neon does not. Mirror that so the row policies are the only gate.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant usage, select on sequences to anon, authenticated;

-- The connection owner must be able to switch to the policy role for member queries.
do $$ begin
  execute format('grant authenticated, anon, service_role to %I', current_user);
end $$;
