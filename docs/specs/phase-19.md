# Phase 19 — Reusable declarative visualisation engine

**Goal.** Replace the one-off lesson canvas with a generic engine that plays
any lesson described as data — no lesson-specific React components. A versioned
JSON scene schema drives an isometric stage, a deterministic timeline and the
side panels.

## Build

- **`lib/lesson/schema.ts`** — `LessonScene` v1: nodes (17 semantic component
  kinds: client, server, api, database, cache, queue, worker, function, class,
  module, file, array, linkedList, tree, graph, matrix, tensor), edges (kind,
  branch, condition, basis), groups, layout hints, `complexity`, structured
  `data` for data components, steps with timeline actions (highlight, flow,
  state, variable, object, stack, transform, source, branch, loop, text),
  parameters and code.
- **`lib/lesson/validate.ts`** — runtime validator (`validateLesson`,
  `assertValidLesson`) returning every problem with a JSON path.
- **`lib/lesson/engine.ts`** — pure `frameAt(lesson, time)`: time is the only
  input, so play/pause/seek/speed/replay stay in sync. Variables and stack
  persist across steps; highlights, flows, packets, branches, loops, source
  lines and complexity are derived per frame. `interpolate` fills `{{param}}`
  text safely (no evaluation).
- **`lib/lesson/layout.ts`** — deterministic isometric placement from layout
  hints + edge layers.
- **`lib/lesson/a11y.ts`** — keyboard shortcut map, text-entry guard, node
  aria labels, frame description.
- **`components/lesson/*`** — `lesson-stage.tsx` (SVG isometric scene, 3D
  boxes for components, structured panels for arrays/trees/graphs/matrices/
  tensors, animated edges + packets, zoom/pan/fit, selection),
  `component-glyph.tsx`, `data-visual.tsx`, `step-panel.tsx`,
  `player-transport.tsx`, `lesson-player.tsx` (play/pause/prev/next/replay/
  reset/speed/timeline/fullscreen, lazy Shiki code pane, reduced motion).
- **Samples** (`lib/lesson/samples/`): HTTP request flow, recursion/call
  stack, database transaction, job queue, BFS graph search, ML inference.
- **`lib/lesson/adapt.ts`** converts phase-18 stored lessons into v1 scenes;
  the Learn tab now plays repo lessons and samples through the same player.
- Tests: schema validation, engine timeline/packets/branches/stack,
  accessibility helpers, layout.

## Constraints

- No arbitrary code in a scene; actions are interpreted declaratively.
- No repository-specific frontend code: scenes are pure data.
- Playback is deterministic: same lesson + time → identically equal frame.

## Acceptance check

- Every sample scene renders and plays; pausing and scrubbing land on the same
  frames as playing did.
- Changing an action's `at` in JSON moves the corresponding highlight/flow.
- Invalid scenes (unknown component, missing node reference, out-of-range
  `at`) are rejected with a path.
- Keyboard: arrows step, Space plays, R replays, F fullscreen, 0 fits.
