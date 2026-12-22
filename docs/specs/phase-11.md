# Phase 11 — Symbol persistence and surfacing

**Goal.** Persist the symbols and relationships produced by the multilingual parser
into Supabase, read them back, and surface them in the existing shared analysis
UI. This is the storage and read layer for the symbol-level graph; graph
algorithms and advanced UI come later.

## Build

- **Additive migration** (`supabase/migrations/20261211000000_symbols.sql`):
  - `symbols` table: child of `files` (cascades on file delete), columns
    `id`, `analysis_id`, `file_id`, `organization_id`, `kind`, `qualified_name`,
    `name`, `language`, `exported`, `evidence` (jsonb), `source_range` (jsonb: `{start, end}`),
    `signature` (nullable text), `doc_comment` (nullable text), `metadata` (jsonb, default '{}').
  - `relationships` table: child of `files` (cascades), columns
    `id`, `analysis_id`, `file_id`, `organization_id`, `kind`,
    `from_kind`, `from_qualified_name`, `to_kind`, `to_qualified_name` (nullable),
    `language`, `evidence` (text), `source_range` (jsonb), `resolution_status`
    (enum: resolved/possible/ambiguous/external/unresolved),
    `metadata` (jsonb, default '{}').
  - Both tables: `unique (id, organization_id)`, composite FK
    `(analysis_id, organization_id) references analyses (id, organization_id) on delete cascade`,
    composite FK `(file_id, organization_id) references files (id, organization_id) on delete cascade`.
  - RLS enabled via existing event trigger; one policy per table matching
    `organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id'))`.
  - Indexes: `(organization_id, analysis_id)`, `(organization_id, file_id)`,
    `(organization_id, qualified_name)` on symbols; `(organization_id, analysis_id, kind)` on relationships.
  - Writer RPCs `insert_symbols(p_analysis_id uuid, p_organization_id uuid, p_symbols jsonb)`
    and `insert_relationships(...)` following the exact pattern from
    `20260928182115_roles_and_routes.sql`: join `jsonb_to_recordset` to `files` by
    `path`, `raise exception` on count mismatch, `revoke execute` from
    `public, anon, authenticated`, `grant execute to service_role`.

- **Extend `lib/pipeline/store.ts`**:
  - After `storeResult` deletes files (which cascades to new tables), chunk
    `result.analysis.symbols` and `result.analysis.relationships` and call the
    two RPCs. Match symbols/relationships to `file_id` by `path` (same pattern
    as routes/roles). Use the same chunk sizes (`SYMBOL_CHUNK = 500`,
    `RELATIONSHIP_CHUNK = 500`).

- **Extend `lib/analysis/load.ts`**:
  - In `loadAnalysis`, after loading files/edges/routes, paginate-read
    `symbols` and `relationships` for the analysis (same `readAll` pattern).
  - Reconstruct `ParseResult.analysis.symbols` and `.relationships` arrays.
  - Pass the rebuilt `ParseResult` through `validateParseResult` (from
    `lib/parser/contract.ts`) so malformed data fails loudly.

- **Surface in existing analysis UI**:
  - The user confirmed "all share same ui" — reuse the current analysis detail
    view. Add a bounded symbol/relationship panel (capped list that grows on
    request, search, filter by kind, rows that jump to the file on the map). Do
    not render every symbol of large repositories simultaneously.

- **Documentation**: Update the qualifiedName uniqueness doc comment in
  `lib/parser/types.ts` to reflect file-scoped identity (C/Go collisions mean
  global uniqueness is not guaranteed; DB key is `(analysis_id, file_id,
  qualified_name)`).

## Constraints

- Migration is additive and reversible where Postgres allows it. No `DROP
  COLUMN` or `DROP TABLE` on existing tables.
- RLS decides access — no `where organization_id = …` in application queries.
- `qualified_name` is **not globally unique** (C uses bare names, Go uses
  package name not path). DB uniqueness is `(analysis_id, file_id,
  qualified_name)`. Do not assume otherwise in queries or UI.
- `storeResult` re-run semantics: deleting files cascades to symbols/
  relationships. New data replaces old — no merge logic.
- `load.ts` must validate via `validateParseResult`; a schema drift fails the
  load, not silently corrupts the UI.
- Vercel Hobby + Supabase Free: symbol payloads must stay within the 500 MB
  project limit. Chunked inserts and paginated reads are mandatory.
- No new infrastructure. No background workers for this phase.

## Acceptance check

1. Run a full analysis on a mixed-language repo (Python + TypeScript + Go).
   Verify in Supabase dashboard: `symbols` and `relationships` rows exist with
   correct `analysis_id`, `file_id`, `organization_id`, and non-null
   `qualified_name`.
2. Reload the analysis page. Symbols and relationships appear in the UI panel.
   Filter by kind works. Clicking a source location navigates to the file.
3. Re-run analysis on the same commit (simulate `storeResult` re-run). Old
   symbols/relationships are gone; new ones match the fresh parse.
4. `node --test "lib/**/*.test.ts"`: all pass (including any new tests for
   store/load round-trip).
5. `npx tsc --noEmit`: clean.
6. `npx eslint lib/parser lib/pipeline lib/analysis`: clean.
7. `npx next build`: fails only on missing `.env.local` Clerk/Supabase values
   (pre-existing, not caused by this phase).

## Not in this phase

- Graph algorithms (SCC, blast-radius, call chains, entry-point discovery,
  coupling metrics).
- Progressive loading / virtualization beyond a basic bounded list.
- Cross-file symbol resolution (import → definition edges across files).
- AI-powered symbol explanations or Wiki generation.
- Visual Learn lessons or interactive simulations.
- Any UI that renders the full symbol graph at once.