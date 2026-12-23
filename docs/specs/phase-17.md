# Phase 17 — DeepWiki documentation engine

**Goal.** Proactive, hierarchical, verified documentation generated from the
parsed structure — not one hand-pressed button but a pipeline that decides what
is worth documenting, generates it bottom-up, verifies it against source, and
measures itself.

## Generation modes (four, per the brief)

| Mode | Depth | Sections | Verification |
|---|---|---|---|
| Quick | essentials | overview, stack, structure, architecture | citation check only |
| Standard | major subsystems | + modules, entry points, flows, endpoints | citation check + spot verification |
| Deep | files + symbols + flows | + classes/functions, patterns, data structures, concurrency, background, error handling | full verification pass |
| Exhaustive | maximum coverage | everything relevant + contribution/extension/deployment | verification + correction pass, lesson-ready output |

**Relevance rule:** a section template is only generated if its evidence
exists. No routes stored → no API endpoints section; no queue tables → no
background processing section. Generic filler is a defect, not a section.

## Pipeline

1. **Selection** — cluster stored files into subsystems from the module graph
   (reuse `lib/graph/fold.ts` + category data). Each subsystem gets a doc task;
   the repository root gets the synthesis tasks. Quick mode caps subsystems at
   3; Standard 8; Deep/Exhaustive unbounded-but-bounded-by-queue.
2. **Hierarchical summarization** — bottom-up: file/symbol facts (already
   stored) → per-subsystem summaries (one model call each, `wikiModel`) →
   repository synthesis calls that consume subsystem summaries, never raw
   files. Each call's input cites the ranges it summarized.
3. **Diagram generation** — Mermaid from verified stored facts only:
   architecture (module edges), sequence (resolved call chains from
   relationships), flow (routes → files → edges), data-flow (edge kinds).
   Every node/edge in a diagram must exist in the stored graph; a diagram
   referencing an invented node is rejected and regenerated once.
4. **Verification stage** — a separate model role (`verifyModel`) checks each
   section's claims against the evidence bundle it names. Claims that fail are
   marked in the document, not silently kept.
5. **Correction stage** — sections with failed claims regenerate once with the
   verifier's findings in the prompt, then stand as corrected or flagged.
6. **Storage** — `wiki_sections` table (additive, RLS): one row per section
   keyed `(analysis_id, section_path)` with `content_hash` of its input
   evidence bundle. Content-addressed: unchanged evidence → cached section
   reused, no model call (same semantics as `ai_cache`). Large bodies in the
   row itself (they are text, not binaries); duplicates across sections are
   removed by the synthesis step referencing subsystem text instead of
   repeating it.
7. **Distribution** — Supabase Queues (`enqueue_job`): one job per section,
   resumable via the existing checkpoint/lease machinery, worker processes
   them like parse jobs. Edge Functions are NOT used in v1 — generation is
   long-running and the worker path already exists; record this decision.
8. **Proactive trigger** — a `complete` analysis run enqueues the Quick doc
   set automatically (config flag `WIKI_AUTO_MODE`, default off on the free
   tier).
9. **Metrics** — `wiki_generation_metrics` (or jsonb on the document): tokens
   per section, cache hits, verification pass rate, dropped citations, wall
   time, per-mode coverage (sections generated / relevant templates).

## Constraints

- Every factual claim cites `[[file:path]]` / `[[symbol:name]]` (existing
  marker system from phase 16).
- Verified vs inferred distinction: the prompts already require
  `[source]/[inferred]/[hypothetical]` labels — the engine keeps them, and
  verification only passes `[source]` claims against stored evidence.
- No new dependency. No LangChain/LangGraph/Inngest.
- Incremental regeneration: re-running an analysis re-enqueues only sections
  whose evidence `content_hash` changed.

## Not built in this session / handoff

Built so far: nothing beyond this spec. Implementation order for the next
session: (1) migration + types for `wiki_sections` + metrics, (2) selection +
hierarchical build on top of `lib/wiki/build.ts`, (3) generation task +
queue distribution, (4) verification + correction, (5) modes + proactive
trigger, (6) viewer integration (sections replace the single-document view),
(7) tests. Tests remain deferred until the app is complete per the standing
instruction, except the citation validator which already has coverage.
