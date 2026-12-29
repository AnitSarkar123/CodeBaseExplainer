# Phase 18 — Visual Learn workspace (v1)

**Goal.** A Learn tab where a generated lesson walks a repository's real
structure step by step on an isometric canvas, with the matching source code
beside it. Lessons are produced from the stored parse, never authored filler.

## Build

- **Additive migration** `20261220000000_learn_lessons.sql`: `learn_lessons`
  one row per lesson (`analysis_id`, `position`, `slug`, `module`, `title`,
  `summary`, `minutes`, `nodes`/`edges`/`steps` jsonb, `code_path`,
  `code_language`, `code_source`, `model`), RLS member read/insert/delete by
  organization.
- **`lib/learn/*`** — one `generate_lesson` worker job per analysis:
  - evidence: subsystems, most-imported files, import counts between
    subsystems, named symbols (reusing `loadStructure` from phase 17);
  - model returns 2–3 lessons as a small graph; every node path, edge and
    symbol is checked against the stored parse (an edge survives only if a
    real import connects its paths);
  - deterministic isometric placement (`layout.ts`);
  - the snippet's source is fetched at the analysed commit and hash-verified
    (`sourceAtCommit`), then stored (capped at 1200 lines);
  - `job.ts` runs in the standalone worker, `queue.ts` enqueues.
- **`/api/learn`** — `GET` returns stored lessons + active job status; `POST`
  enqueues a run.
- **UI** — the Learn tab (`/analyses/[id]/learn`) loads lessons for the analysis,
  offers **Generate lessons**, polls the job, and plays the generated lesson:
  isometric canvas, step narration, synchronized source viewer (active lines),
  play/pause/prev/next/replay/reset/speed/timeline.
- Hand-authored demo lessons were removed from the product path.

## Constraints

- Grounded: no node, edge or symbol outside the stored parse; an unresolvable
  edge is dropped, not invented.
- No repository code is executed; the canvas is SVG rendered from data.

## Acceptance check

- On a completed analysis, the Learn tab shows **No lessons yet** with a
  **Generate lessons** button.
- With `pnpm worker --types=generate_lesson` running, clicking it produces
  lessons; each lesson's nodes and edges exist in the analysis's stored graph.
- Stepping through a lesson updates the canvas highlight and the source
  viewer's highlighted line range together.

*(Superseded as the primary Learn experience by phases 19–20; the storage and
generation code remain.)*
