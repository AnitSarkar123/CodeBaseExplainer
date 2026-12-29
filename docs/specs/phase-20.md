# Phase 20 — AI course generation pipeline

**Goal.** A repository-specific course: an outline chosen from what the
stored parse actually contains, then one complete lesson per outline entry
(objectives, prerequisites, intuitive and technical explanation, labelled
claims, misconceptions, review questions, exercises, sources, and a validated
visual scene). Progressive from overview to advanced, bounded per mode.

## Build

- **Additive migration** `20261221000000_course.sql`:
  - `course_outlines` — one outline per analysis (mode, outline jsonb, model,
    content hash).
  - `course_lessons` — one row per planned lesson (`lesson_id`, `module_id`,
    `position`, `status` planned/generated/verified/rejected, `content` jsonb,
    `findings`), RLS member read/insert/delete.
- **`lib/course/schema.ts`** — outline + lesson document types; subjects enum
  (introduction, prerequisites, architecture, initialization, abstractions,
  files, functions-and-classes, design patterns, execution flows, API
  lifecycle, database, data structures, algorithms, math, ML pipelines,
  concurrency, error handling, testing, extension points, contribution);
  claim bases `static` / `runtime` / `simplified`.
- **`lib/course/validate.ts`** — outline and lesson validators; every scope
  dir/file/symbol must exist in the stored parse, sources must resolve,
  symbols must be declared in the cited file, scene edges labelled `static`
  must be backed by a parsed import.
- **`lib/course/subjects.ts`** — deterministic eligibility gate from the parse
  (no routes → no API lifecycle lesson; no tests → no testing lesson; etc.).
- **`lib/course/evidence.ts`** — outline evidence (subsystems, hotspots,
  connections, symbols, routes, wiki digest) and scoped lesson evidence.
- **`lib/course/prompt.ts` + `generate.ts`** — separate document and scene
  model calls (the provider output cap makes one combined call truncate); one
  correction round with the exact validation problems; compact retry when a
  response is cut off; claim verification against the same evidence with a
  correction round.
- **`lib/course/job.ts` + `queue.ts`** — `generate_lesson` jobs with a `stage`
  payload: `outline` plans and fans out one lesson job per entry, capped per
  mode (`standard` 6, `deep` 10, `exhaustive` 16); `lesson` runs
  generate → validate → verify → correct → attach hash-verified code source.
  Stale queued jobs (no worker, expired lease) no longer block the UI.
- **`/api/course`** — GET outline/lessons/active jobs; POST plan course or
  regenerate one lesson by id.
- **UI** — `components/learn/use-course.ts`, the Learn side of
  `lesson-player` (tabbed aside), `course-notes.tsx` (objectives,
  prerequisites, intro, technical + claim basis labels, misconceptions,
  review, interactive exercises), pending-lesson list with **Generate** and
  per-lesson **↻ Regenerate**.

## Constraints

- Nothing invented: scope, sources, symbols and static edges resolve against
  the stored parse or the lesson is rejected/dropped; no runtime metrics are
  claimed.
- Bounded: lesson count per mode, correction attempts, max steps.
- Reuse: unchanged evidence (hash) skips regeneration.

## Acceptance check

- **Generate course** on pgmpy (deep) produces an outline whose modules match
  the repository and 10/10 verified lessons, each with objectives, intro,
  technical text, misconceptions, review, exercises and a playable scene.
- The sidebar shows pending lessons with **Generate** and finished lessons
  with **↻**; clicking either enqueues exactly one job.
- A lesson whose scene references a symbol or edge not in the parse fails
  validation and is corrected or rejected.
