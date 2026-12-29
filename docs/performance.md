# Scalability, limits and resource efficiency

Verified against the official docs on 2026-12-28:

- **Vercel Hobby** (vercel.com/docs/plans/hobby, vercel.com/docs/functions/limitations):
  300 s maximum function duration, 2 GB function memory, 4 CPU-hours active CPU and
  360 GB-hours provisioned memory per month, 1M function invocations, 100 GB fast
  data transfer, 100 MB static uploads per deployment, 45-minute builds, 100 cron
  jobs per project. Functions run single-region.
- **Supabase Free** (supabase.com/pricing): 500 MB database (shared CPU, 500 MB RAM),
  1 GB file storage, 5 GB egress (+5 GB cached egress), 50k MAU, 500k Edge Function
  invocations/month, 2 active projects, projects pause after a week of inactivity.
- **AI provider** (`lib/ai/config.ts`): 100k context budget and an 8,192-token output
  cap per call (DeepSeek V4); token usage is gated per provider/day in `ai_token_usage`.

## Analysis modes (`lib/pipeline/limits.ts`)

Repositories above 140 MB (GitHub's size estimate) automatically use **large** mode.
Environment overrides (`ANALYSIS_MAX_FILES`, `ANALYSIS_MAX_CANDIDATE_BYTES`,
`ANALYSIS_MAX_FILE_BYTES`, `ANALYSIS_MAX_ARCHIVE_BYTES`, `ANALYSIS_MAX_EXTRACTED_BYTES`,
`ANALYSIS_MAX_ARCHIVE_ENTRIES`) let a self-hosted worker go further.

| Limit | standard | large |
| --- | --- | --- |
| candidate files parsed | 5,000 | 1,500 |
| candidate bytes read | 96 MB | 32 MB |
| per-file byte cap | 1 MB | 512 KB |
| excluded directories | adapter only | also `third_party`, `vendor`, `deps`, `extern`, `dist`, `build`, `gen`, `fixtures`, `coverage`, `site-packages`, … |
| archive stream cap | 100 MB | 1 GB (streamed, never stored) |
| extracted bytes (after exclusions) | 250 MB | 128 MB |
| archive entries | 20,000 | 400,000 |
| hard refusal size | 2 GB | 4 GB |

Large mode is a **bounded sample, not a full map**: an excluded directory or a file
beyond the byte budget is not parsed, and the coverage report records it
(`coverage.sampling = { mode, complete, omittedFiles, candidateBytes }`). Imports
pointing at sampled-out files are classified `excluded / sampled-out`, not treated as
parser errors. The archive is streamed; excluded trees are skipped before they touch
disk, so the extracted-byte budget goes to real source.

## Measured ingestion benchmark

`node --experimental-strip-types scripts/benchmark-ingestion.ts` on a synthetic
TypeScript repository (chain of imports), Node 24:

| repository | files | mode | parsed | edges | wall time | peak RSS | retained heap |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tiny | 10 | standard | 11 | 9 | 190 ms | 115 MB | 4 MB |
| small | 100 | standard | 101 | 99 | 746 ms | 139 MB | 0 MB |
| medium | 500 | standard | 501 | 499 | 3.7 s | 180 MB | 24 MB |
| large | 1,500 | standard | 1,501 | 1,499 | 8.8 s | 279 MB | 58 MB |
| xlarge | 3,000 | standard | 3,001 | 2,999 | 16.3 s | 333 MB | 43 MB |
| sampled-3000 | 3,000 | large (300 cap) | 300 | 296 | 1.6 s | 333 MB | 9 MB |

Rough scaling: ~5 ms per parsed file and ~50–70 KB of retained heap per file in these
fixtures (well under the 2 GB function / worker memory limit at the 5,000-file cap).

## What fits in the free tier

- **Fits comfortably:** repositories up to ~5,000 source files and ~100 MB archives
  (the "large"/"xlarge" rows above), e.g. pgmpy-sized scientific libraries.
- **Fits only as a bounded sample:** mid-size monorepos / web apps above 140 MB
  (auto large mode — up to 1,500 files parsed; excluded trees listed in coverage).
- **Not supported in full on free cloud:** Chromium-scale repositories (tens of
  thousands of files, gigabyte archives). They are refused above the hard limit or
  analysed only as a sample; a full parse needs the standalone worker with raised
  `ANALYSIS_MAX_*` budgets and local disk/CPU.

## Other resilience measures

- **Queue + worker**: every generation/verification job is its own queue row with
  leases, heartbeats, retries and idempotency keys; the standalone worker remains the
  fallback for long work. Stale jobs (expired lease / old queued) no longer block the UI.
- **Batching**: DB writes are chunked (`store.ts`), analysis reads are batched in
  parallel pages (`lib/analysis/load.ts`), and new indexes (migration
  `20261224000000_performance.sql`) cover the hot lookups (`files`, `symbols`,
  `relationships`, `analyses` stale check, active queue jobs, artifacts).
- **Incremental / content-addressed**: re-ingestion records a changed/unchanged/deleted
  diff, wiki sections and lessons are cached by content hash, and `ai_cache` serves
  repeated model inputs.
- **Graceful degradation**: large mode sampling, partial wikis while sections stream,
  verification jobs that skip missing content, and bounded AI steps.
- **Resource dashboard**: `/resources` (backed by the `resource_report` RPC) shows actual
  database size, artifact storage, AI token usage, queue counts and analysis counts.
- **Retention**: `prune_operational_data(p_days)` removes finished queue history and old
  verification reports; run it from cron/service role when the database approaches the
  500 MB quota.
