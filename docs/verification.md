# Independent verification pipeline

Every piece of AI-generated explanation content can be verified independently
of the prompt that produced it: DeepWiki sections, Visual Learn lessons, and
chat answers. The pipeline lives in `lib/verify/` and runs asynchronously in
the worker as `verify_citations` jobs (`lib/verify/job.ts`).

## Passes

1. **Generation** — the existing generators (`lib/wiki`, `lib/course`,
   `lib/agent`) produce content from retrieved evidence.
2. **Claim extraction** — `extract.ts` pulls sentence-level claims and
   citations out of markdown (`[source]` / `[inferred]` / `[hypothetical]`,
   `[[file:...]]`, `[[symbol:...]]`, `[path:start-end]`) and out of lesson
   documents (`claims` + `sources`).
3. **Deterministic validation** — `deterministic.ts` checks cited files,
   symbols and line ranges against the stored parse, checks lesson scenes
   (`validateLesson` + `sceneGroundingIssues`) and flags unknown code-like
   identifiers. This is the only pass that can mark a claim **verified**.
4. **Independent model check** — `model.ts` asks the verify model, with a
   prompt separate from all generation prompts, whether each claim is
   supported/contradicted/unclear. It receives the evidence summary plus fresh
   hash-verified excerpts of cited files. Its verdict can only *downgrade* a
   claim (contradicted → unresolved). Model agreement is never proof.
5. **Correction** — existing bounded correction loops in the wiki and course
   pipelines re-prompt once (twice in exhaustive) with the findings.
   `CORRECTION_BUDGET` and `MODEL_CLAIM_BUDGET` bound every loop; no
   regeneration can run forever.
6. **Report** — `store.ts` persists the full result in `verification_reports`
   (status, per-claim results, issue counts, attempts, whether a correction
   ran and which model was used).

## Statuses

| status | meaning |
| --- | --- |
| `verified` | every `[source]` claim's citations exist in the parsed index and no issue was found |
| `partially-supported` | some claims verify, others are contradicted, uncited or point at unknown files |
| `inferred` | the content only contains labelled inference / hypothetical statements |
| `unresolved` | nothing could be verified deterministically |

Issue kinds tracked: `unsupported-claim`, `incorrect-citation`,
`missing-coverage`, `inconsistent-terminology`, `invalid-scene`.

## Async execution

After a wiki section, course lesson or chat answer is stored, the worker
enqueues a `verify_citations` job on the existing Supabase queue. The job loads
fresh evidence, runs the pipeline, and writes a report. Missing content is a
clean skip — it never retries. Run the worker with `verify_citations` included:

```
pnpm worker --types=parse,generate_wiki,generate_lesson,verify_citations
```

## Evaluation fixtures

`lib/verify/verify.test.ts` contains labelled fixtures (correct file, correct
symbol, correct range, invented file, invented symbol, out-of-range range,
uncited claim, inferred claim, mixed body). The suite measures classification
accuracy against the expected statuses: **9/9 fixtures classified correctly
(100%)**. A live run against the stored pgmpy course lesson (`deep` mode)
produced **24 incorrect citations** (line ranges past the end of
`pgmpy/__init__.py`) and **1 unsupported claim**, showing the pipeline catches
defects the generator accepted.

## Known limitations

- **Citation verification is structural, not semantic.** A claim whose file
  exists and whose line range is valid is `verified` at the citation level;
  whether the file's contents actually support the sentence is the model
  verifier's job, and its verdict can only downgrade, never certify.
- **Free-text lesson claims have no inline citations.** For lesson documents
  every claim inherits the lesson's declared sources, so the deterministic
  check is per-lesson, not per-claim.
- **Line ranges require the file to have been indexed.** Files fetched
  directly from GitHub (README/CONTRIBUTING for contribution mode) are not part
  of the indexed lines and are not range-checked.
- **The terminology check is heuristic** and intentionally conservative; it
  flags unknown snake_case/camelCase identifiers in backticks and can miss
  prose-level inconsistencies.
- **Verification is asynchronous**, so a report can land some seconds after
  the content; the UI does not block on it.
