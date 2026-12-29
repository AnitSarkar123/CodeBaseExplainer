# Phase 24 — Independent verification pipeline

**Goal.** Verify AI-generated explanations, wiki sections, lessons, and chat
answers independently of the generator: extract claims, check citations and
graph/scene facts deterministically, run a separate model verifier against
evidence, record status and remaining uncertainty, and bound every correction
loop.

## Build

- **Additive migration** `20261223000000_verification_reports.sql`:
  `verification_reports` (`content_kind` wiki/lesson/chat/tutor, `content_ref`,
  `status`, `summary`/`report` jsonb, `attempts`, `corrected`, `model`),
  unique per analysis + kind + ref, RLS member read.
- **`lib/verify/`**:
  - `types.ts` — statuses `verified`, `partially-supported`, `inferred`,
    `unresolved`; issue kinds `unsupported-claim`, `incorrect-citation`,
    `missing-coverage`, `inconsistent-terminology`, `invalid-scene`;
    correction budgets (0/1/1/2) and model-claim budgets (0/4/10/16).
  - `extract.ts` — sentence-level claim + citation extraction from markdown
    (`[source]`/`[inferred]`/`[hypothetical]`, `[[file:…]]`, `[[symbol:…]]`,
    `[path:start-end]`) and from lesson `claims` + `sources`.
  - `deterministic.ts` — checks cited files, symbols and line ranges against
    the stored parse, validates lesson scenes and static edges
    (`sceneGroundingIssues`), flags unknown code-like identifiers.
  - `evidence.ts` — loads stored grounding and fetches fresh hash-verified
    excerpts of cited files for the model pass.
  - `prompt.ts` / `model.ts` — separate verifier prompt and `verifyModel`
    call; verdicts can only downgrade (contradicted → unresolved), never
    promote a claim.
  - `pipeline.ts` — deterministic priority: only deterministically checked
    claims can be `verified`; model agreement never certifies an uncited
    claim.
  - `store.ts` / `job.ts` — persist reports; `verify_citations` worker job for
    wiki sections, lessons, and chat answers (missing content is a clean
    skip). Enqueued after each wiki section, course lesson and chat answer is
    stored.
- **Worker** — `verify_citations` handled by `runVerifyJob`.
- **`docs/verification.md`** — architecture, statuses, async execution, eval
  fixtures, known limitations.
- **Eval fixtures** (`lib/verify/verify.test.ts`) — 9 labelled fixtures,
  100% classification accuracy; live run on a stored pgmpy lesson found 24
  incorrect citations (ranges past end of file) and 1 unsupported claim.

## Constraints

- Never treat two model calls agreeing as proof; deterministic source/graph
  evidence has priority.
- Bounded correction attempts; no infinite regeneration.
- Missing content never causes retries.

## Acceptance check

- A `verify_citations` job for a wiki section, lesson or chat answer writes a
  row in `verification_reports` with status + summary + issue list.
- An invented file/symbol/range is reported as `incorrect-citation`; an
  uncited claim as `missing-coverage`; a contradicted static claim as
  `unsupported-claim`; an invalid scene as `invalid-scene`.
- `node --test lib/verify/verify.test.ts` prints "verification eval: 9/9".
