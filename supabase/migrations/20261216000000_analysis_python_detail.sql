-- The parser's Python-level detail (symbols with decorators/bases/annotations,
-- and the projects' dependencies/frameworks/entry points) is part of a parse
-- result and the load-time contract validates it, so it is stored alongside
-- everything else a reload reconstructs. Nullable: rows completed before this
-- column existed reload as outdated by schema version instead.

alter table public.analyses
  add column python_symbols jsonb,
  add column python_projects jsonb;
