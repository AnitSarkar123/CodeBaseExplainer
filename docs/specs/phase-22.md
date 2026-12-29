# Phase 22 — Repository-aware AI tutor

**Goal.** A tutor inside Visual Learn that teaches from the real repository:
explanations at three levels, alternative explanations, concept comparisons,
quizzes and exercise kinds with remediation, a personalized learning path,
weakness tracking and a dedicated contribution mode built from real files and
real GitHub issues.

## Build

- **Additive migration** `20261222000000_tutor_progress.sql`: `tutor_progress`
  (one row per analysis + learner; `user_id`, `level`, `completed_lessons`,
  `bookmarks`, `quiz_results`, `weak_concepts`), RLS restricting every row to
  the JWT subject inside the organization.
- **`lib/tutor/`**:
  - `schema.ts` / `validate.ts` — tutor requests, result types, question
    validation (options, correct index, explanation, remediation, concept,
    source); sources filtered against files that exist in the analysis.
  - `prompt.ts` + `agent.ts` — reuses the existing repository chatbot
    (`runAgentToCompletion`, with an optional system-prompt override) to
    retrieve evidence with tools; returns validated JSON; retry once when the
    reply isn't JSON or fails shape validation; bounded tool budget.
  - `path.ts` — deterministic learning path and prerequisite recommendations
    from the course outline + completed lessons + weak concepts.
  - `contribution.ts` — contribution mode data from the repo at the analysed
    commit (README/CONTRIBUTING/etc., scripts from package.json/Makefile/
    pyproject, test layout/frameworks, import hotspots as extension points,
    navigation) and real GitHub issues (empty + noted when unreachable);
    practice tasks are explicit non-issues.
  - `progress.ts` — patch merging for level, completion, bookmarks, quiz
    results and weak concepts.
- **APIs** — `POST /api/tutor` (explain / compare / quiz / practice / predict /
  debug / navigation / prerequisites / path), `GET/POST /api/tutor/progress`,
  `GET /api/tutor/contribution`.
- **UI** — **Tutor** tab in the lesson aside (`components/tutor/`): level
  selector, context (current lesson, step, selected component/edge), action
  buttons, compare input, quiz/exercise cards with answer checking,
  explanations, targeted remediation, self-check for open tasks, weak-concept
  chips, progress counters, "Ask follow-up" opening the chat dock with the
  selected file attached; contribution view with documents, local dev commands,
  tests, navigation, extension points, real issues and labelled practice tasks.

## Constraints

- Grounded in the analysed repository; answer retries bounded.
- Deterministic path does not block on a missing outline.
- Never claim illustrative simulations are real execution.

## Acceptance check

- `Explain` / `Another way` / `Go deeper` return valid explanations with
  source files that exist in the repository.
- `Quiz me` grades answers, shows explanations and remediation, and wrong
  answers add a weak concept (removed after a correct answer or manual
  resolve).
- `Contribution mode` lists real files, real open issues (or an explicit
  "could not be retrieved" note) and practice tasks marked as not real issues.
