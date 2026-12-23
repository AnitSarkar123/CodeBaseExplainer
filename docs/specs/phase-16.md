# Phase 16 — Wiki workspace (v1)

**Goal.** A generated, cited overview document per analysis: what the
repository is, how it is structured, and where to start reading — every claim
anchored to the parsed structure.

## Build

- **`wiki_documents`** (additive migration, RLS member policy, one row per
  analysis — a regenerate replaces the row, same semantics as chunk
  replacement). Body, model id, created_at. No `ai_cache` row: the document is
  itself the stored artifact, regeneration is rare, and widening the cache's
  task check constraint for one low-value hit is not worth a migration.
- **`lib/wiki/build.ts`** — assembles the `WikiInput` the prompts already
  define from stored rows: files, edges, routes, symbols, resolved call
  relationships, and the insights from `lib/graph/insights.ts` (cycles,
  unimported, heavily imported, long files). Server-side reads through the
  member client for generation-triggering requests.
- **`lib/wiki/generate.ts`** — one call through `lib/ai/client.ts` on the
  `wikiModel` role, prompt from `lib/ai/prompts.ts` (no new prompt text — the
  WIKI_SYSTEM contract already exists). Citations in the body use the
  `[[file:path]]` / `[[symbol:name]]` markers the prompt demands; generation
  validates every marker against stored files and symbols, keeps the valid
  ones as structured citations, and records dropped ones. An invented path
  never renders as a link.
- **Routes**: `GET /api/wiki?analysisId` (the stored document, or absent),
  `POST /api/wiki` (generate/replace; admin of the generation is the request
  itself).
- **Page** `/analyses/[id]/wiki` + `components/wiki/wiki-viewer.tsx`: sections
  split on markdown headings, rendered with the chat markdown renderer,
  `[[file:path]]` markers clickable into the source explorer, regenerate
  button with the generating state, footer with model id and generated time.
  Empty state states plainly that no wiki exists yet.

## Constraints

- Generation is a single model call on the whole structure — no per-section
  loop in v1; the prompt already asks for one document.
- All counts in the input come from stored rows; nothing is estimated.
- Not built in v1: per-section editing and version history (the plan's editor
  phases) — recorded here, built later.

## Acceptance check

1. Open the wiki page of a completed analysis, press Generate; sections render
   with citations that resolve to real files.
2. A citation click lands in the source explorer at that file.
3. Regenerate replaces the document; the footer's timestamp moves.
4. A member of another organization sees no document.
