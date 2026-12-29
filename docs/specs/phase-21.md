# Phase 21 — Interactive simulations

**Goal.** Let learners change inputs (sliders, selects, toggles, text) and
re-run a deterministic, browser-side simulation whose whole scene — diagram,
active components, variables, formulas, calculations, source highlight,
narration and final output — re-synchronises automatically.

## Build

- **`lib/sim/schema.ts`** — `SimulationSpec` v1 added as optional
  `simulation` on a `LessonScene`: `template`, `title`, `provenance`
  (`illustrative` | `conceptual`), optional `note`, `inputs` (number/select/
  text/toggle with defaults and bounds), `params`, `bind` (role name → scene
  node/edge id).
- **`lib/sim/templates/`** — 15 pure deterministic templates: array-search
  (linear/binary), bubble sort, recursion (factorial stack), swap-vars,
  arithmetic expression evaluator, graph BFS, tree traversal, API flow
  (auth + cache hit/miss + database), DB transaction (commit/rollback),
  queue processing (retry + dead letter), concurrency scheduler, async chain,
  matrix multiplication, softmax with temperature, gradient descent.
- **`lib/sim/run.ts`** — `coerceInputs` (clamp numbers, validate selects,
  bound text) and `runSimulation`, which never throws: bad input returns an
  error frame (bad expression, unsorted binary search, empty array, division
  by zero…).
- **`lib/sim/validate.ts`** — runtime validation of specs including every
  `bind` target existing in the scene; called from `validateLesson`.
- **`lib/sim/frame.ts`** — maps a trace frame into the existing `SceneFrame`
  with roles resolved through `bind`.
- **Player integration** — when `scene.simulation` exists the player runs the
  template in the browser, rebuilds the timeline from the trace, resets to
  frame 0 on any input change, and re-renders the stage, variables, source
  highlight and narration from the same frame.
- **UI** — `components/lesson/sim-panel.tsx`: provenance label + note,
  per-input controls, error display, formula, calculation, final output.
- **Prompt/schema** — course scene prompts may select and configure a
  template; outputs are validated structurally.
- **Sample** — `search-sim.ts` (array search with target slider and algorithm
  select), included in the sample scenes.
- Tests: every template deterministic, input change alters trace/output,
  systems branches, math calculations, invalid inputs, coercion, validation,
  frame conversion.

## Constraints

- No `eval`; no model- or repository-supplied code is run; templates are
  authored functions in the bundle.
- Simulations never claim real runtime metrics; `illustrative` /
  `conceptual` labels are shown on the panel.

## Acceptance check

- Open **Search an array interactively**: moving the Target slider or
  switching the algorithm changes the step count, variables and output
  immediately, with the provenance note visible.
- Entering an invalid expression / unsorted array shows an error frame rather
  than a crash.
- With reduced motion, packets stay static while values still update.
