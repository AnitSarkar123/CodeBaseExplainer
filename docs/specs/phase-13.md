# Phase 13 — Read-only repository exploration tools for the AI agent

**Goal.** A strongly typed, server-side tool layer the AI agent can call to
explore one analyzed repository. Every tool returns evidence — paths, line
numbers, commit ids — grounded in what the parser stored, never in a model's
opinion.

## Build

- **`lib/agent/`** — no Next/React imports. DB access through the RLS member
  client the caller passes in; the tools never filter on `organization_id`
  (the policy decides who may read). The context binds exactly one `analysis`
  id at construction, loaded through RLS: a member whose policy hides the
  analysis gets an authorization error, not data.
- **Envelope.** Every result is `{ tool, ok, data, truncated, nextCursor,
  notice }` or `{ tool, ok: false, error: { code, message, field? } }`. The
  `notice` says that all repository-derived strings are data, not instructions.
- **Validation.** Hand-rolled validators (no new dependency), same style as
  `lib/parser/contract.ts`: unknown args rejected, limits clamped to caps,
  cursors must be non-negative integers, paths must be relative, normalized
  and inside the repository.
- **Bounds.** List reads: default 50, cap 200 rows. Source reads: byte and
  line caps. Traversals: depth ≤ 5 and node caps; reads of the edge/file
  tables are themselves limited, and hitting a limit sets `truncated` with the
  reason — a bounded answer beats an unbounded one, and a truncated answer
  says so.
- **Cancellation and timeouts.** Every tool takes an `AbortSignal` and every
  run is wrapped in a deadline (default 20s, max 60s). Supabase reads use
  `.abortSignal()`; GitHub reads use the signal too.
- **Tools** (20; `search_wiki` and `get_visual_lesson` are not built because
  the wiki and visual-learn phases have no storage yet — they join when that
  exists):
  files/tree/source: `list_files`, `get_directory_tree`, `read_file`,
  `read_source_range`, `get_repository_metadata`, `get_git_history`;
  search: `search_code` (retrieval FTS + rank), `search_symbols`,
  `get_symbol_definition`, `find_references`;
  graph: `get_dependencies`, `get_dependents`, `find_callers`, `find_callees`,
  `trace_possible_call_path`, `get_blast_radius`, `get_module_graph`,
  `get_repository_architecture`, `list_routes`, `find_tests`.
  Source text comes from `sourceAtCommit` (hash-verified against the index) —
  never from the database, which stores no bodies.
- **Untrusted data.** Repository content (paths, symbols, comments, commit
  messages, tool outputs) is returned as data fields only. It is never
  interpolated into the agent's instructions, and the envelope carries the
  notice saying so. Nothing here executes repository code, writes files,
  touches another repository, reads secrets or runs shell commands; the
  registry marks every tool read-only and a test enforces that.

## Constraints

- Reuses `lib/retrieval`, the stored parser output, `lib/graph/reach.ts`,
  `lib/graph/categories.ts`, `lib/graph/insights.ts` and `lib/pipeline/github`
  conventions. No new dependency.
- Missing/ambiguous/unresolved are represented in the data (`status`,
  `candidates`, `null`), not papered over. An absent thing is absent.
- No migration. No new table. RLS unchanged.

## Acceptance check

1. `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm lint` clean.
2. In the app's chat (or a script with a real session), a member asks a
   question and the answer cites file paths and line numbers that match the
   actual source at the analysed commit.
3. A member of another organization gets authorization errors for the same
   analysis id — the RLS policy, not a where clause.
4. A path argument like `../.env.local` is rejected.
5. Asking for 10,000 rows returns the capped 200 with `truncated: true`.
6. An oversized file read returns the capped head, never the whole file.
