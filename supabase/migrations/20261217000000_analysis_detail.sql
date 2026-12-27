-- The unified analysis carries three arrays that have no dedicated table —
-- directories, packages and unresolved references. The load-time contract
-- validates them, so they are stored with the rest of the parse result.
-- Nullable: rows completed before this column existed reload as outdated by
-- schema version instead.

alter table public.analyses
  add column analysis_detail jsonb;
