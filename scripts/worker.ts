#!/usr/bin/env node
/**
 * Optional standalone worker.
 *
 * Edge Functions cannot hold a 100 MB archive, unpack it, or run ts-morph over
 * thousands of files inside their wall-clock and memory limits. This process
 * does that work on a machine that can, using the same queue RPCs as the Edge
 * workers, so a job is claimed by exactly one of them.
 *
 * It is optional: nothing in the request path requires it. Run it when a
 * repository is too large for the Edge parse worker.
 *
 *   node --experimental-strip-types scripts/worker.ts --concurrency=2 --types=parse
 */

import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "../lib/supabase/admin.ts";
import { withUserAi } from "../lib/ai/byok.ts";
import { withUserDatabase } from "../lib/db/byo.ts";
import {
  AbandonedError,
  claimJob,
  heartbeatJob,
  checkpointJob,
  completeJob,
  failJob,
  isJobCancelled,
  type ClaimedJob,
  type JobType,
} from "../lib/supabase/queue.ts";
import { parseSelection, selectFiles } from "../lib/parser/index.ts";
import { SCHEMA_VERSION } from "../lib/parser/types.ts";
import { indexAnalysis } from "../lib/retrieval/index.ts";
import { storeResult, storedCoverage } from "../lib/pipeline/store.ts";
import { downloadArchive, estimateRepository, parseRepositoryUrl } from "../lib/pipeline/github.ts";
import { limitsForEstimate } from "../lib/pipeline/limits.ts";
import { AlreadyRunningError, claimAnalysis } from "../lib/pipeline/run.ts";
import { runWikiSectionJob } from "../lib/wiki/job.ts";
import { runLessonJob } from "../lib/learn/job.ts";
import { isCourseJobPayload, runCourseJob } from "../lib/course/job.ts";
import { runVerifyJob } from "../lib/verify/job.ts";
import { maybeAutoEnqueueWiki } from "../lib/wiki/queue.ts";
import type { Database, Json } from "../lib/supabase/database.types.ts";

type Db = SupabaseClient<Database>;

const LEASE_SECONDS = 300;
const HEARTBEAT_MS = 60_000;
const IDLE_POLL_MS = 5_000;
const ERROR_BACKOFF_MS = 10_000;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const concurrency = args.concurrency ?? 2;
  const jobTypes = args.types ?? (["parse"] as JobType[]);

  const db = createAdminSupabase();
  const workerId = `standalone-${process.pid}-${Date.now()}`;
  console.log(`worker ${workerId}: concurrency ${concurrency}, types ${jobTypes.join(", ")}`);

  const active = new Set<AbortController>();
  let stopping = false;

  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`worker ${workerId}: ${signal}, finishing ${active.size} job(s)`);
    for (const controller of active) controller.abort();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  const lanes = Array.from({ length: concurrency }, (_, i) =>
    runLane(db, `${workerId}-${i}`, jobTypes, active, () => stopping),
  );
  await Promise.all(lanes);
  console.log(`worker ${workerId}: stopped`);
}

async function runLane(
  db: Db,
  laneId: string,
  jobTypes: JobType[],
  active: Set<AbortController>,
  isStopping: () => boolean,
): Promise<void> {
  while (!isStopping()) {
    let job: ClaimedJob | null;
    try {
      job = await claimJob(db, jobTypes, LEASE_SECONDS);
    } catch (error) {
      console.error(`${laneId}: claim failed:`, describe(error));
      await sleep(ERROR_BACKOFF_MS);
      continue;
    }

    if (!job) {
      await sleep(IDLE_POLL_MS);
      continue;
    }

    const controller = new AbortController();
    active.add(controller);
    try {
      await runJob(db, laneId, job, controller.signal);
    } finally {
      active.delete(controller);
    }
  }
}

async function runJob(db: Db, laneId: string, job: ClaimedJob, signal: AbortSignal): Promise<void> {
  const label = `${laneId} job ${job.msgId} (${job.jobType}, attempt ${job.attempts}/${job.maxAttempts})`;
  console.log(`${label}: started`);

  let leaseLost = false;
  const heartbeat = setInterval(() => {
    void heartbeatJob(db, job.msgId, LEASE_SECONDS)
      .then((held) => {
        if (!held) {
          leaseLost = true;
          signal.dispatchEvent(new Event("abort"));
        }
      })
      .catch((error: unknown) => console.error(`${label}: heartbeat failed:`, describe(error)));
  }, HEARTBEAT_MS);

  try {
    const result = await dispatch(db, job, signal);
    if (leaseLost) throw new AbandonedError("lease expired");
    await completeJob(db, job.msgId, result);
    console.log(`${label}: completed`);
  } catch (error) {
    if (error instanceof AbandonedError || signal.aborted) {
      // The lease is gone or the operator is stopping us. Either way the job
      // is not ours to fail: recovery will requeue it if it was a crash.
      console.log(`${label}: abandoned (${describe(error)})`);
      return;
    }
    const outcome = await failJob(db, job.msgId, describe(error));
    console.log(`${label}: failed (${outcome.outcome})`);
  } finally {
    clearInterval(heartbeat);
  }
}

async function dispatch(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  // A job enqueued by a learner with their own key carries the user id; the
  // whole job then runs against that key instead of the server's.
  const userId = readJobUserId(job.payload);
  return withUserDatabase(db, userId, () => withUserAi(db, userId, () => dispatchJob(db, job, signal)));
}

function readJobUserId(payload: Json): string | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const value = (payload as Record<string, Json | undefined>).userId;
  return typeof value === "string" && value !== "" ? value : null;
}

async function dispatchJob(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  switch (job.jobType) {
    case "parse":
      return runParseJob(db, job, signal);
    case "generate_wiki":
      return runWikiSectionJob(db, job, signal);
    case "generate_lesson":
      if (isCourseJobPayload(job.payload)) return runCourseJob(db, job, signal);
      return runLessonJob(db, job, signal);
    case "verify_citations":
      return runVerifyJob(db, job, signal);
    default:
      // Claiming a type this process cannot run would burn an attempt and
      // eventually dead-letter a job that was never broken.
      throw new Error(`standalone worker does not handle ${job.jobType}`);
  }
}

type ParsePayload = { analysisId: string; repoUrl: string; commitSha: string };

function readParsePayload(payload: Json): ParsePayload {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("parse payload is not an object");
  }
  const { analysisId, repoUrl, commitSha } = payload as Record<string, Json | undefined>;
  if (typeof analysisId !== "string" || typeof repoUrl !== "string" || typeof commitSha !== "string") {
    throw new Error("parse payload is missing analysisId, repoUrl or commitSha");
  }
  return { analysisId, repoUrl, commitSha };
}

async function runParseJob(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  const { analysisId, repoUrl, commitSha } = readParsePayload(job.payload);
  const repository = parseRepositoryUrl(repoUrl);

  // The row must be claimed running before any stage write — the schema
  // requires a staged row to not be queued — and only one run may own it.
  // claimAnalysis is the request path's own claim: it clears the last run's
  // outcome in the same write and takes over a stale row, so the worker and
  // the request path cannot disagree about who owns the analysis.
  try {
    await claimAnalysis(db, analysisId);
  } catch (error) {
    if (error instanceof AlreadyRunningError) throw new AbandonedError("another run owns this analysis");
    throw error;
  }

  const checkpoint = async (stage: string, message: string): Promise<void> => {
    await assertAlive(db, job.msgId, signal);
    await setStage(db, analysisId, job.organizationId, stage, message);
    const held = await checkpointJob(db, job.msgId, { stage, message });
    if (!held) throw new AbandonedError("lease expired");
  };

  const workdir = await mkdtemp(path.join(tmpdir(), "cartograph-worker-"));
  try {
    let estimatedBytes: number | null = null;
    try {
      estimatedBytes = (await estimateRepository(repository)).estimatedSizeBytes;
    } catch {
      // The estimate is optional; without it the standard limits apply.
    }
    const limits = limitsForEstimate(estimatedBytes);
    await checkpoint("fetch", `Downloading ${repository.owner}/${repository.name} at ${commitSha.slice(0, 7)} (${limits.mode} mode)`);
    await downloadArchive(repository, commitSha, workdir, { limits });

    await checkpoint("select", limits.mode === "large" ? "Walking the repository (large mode: bounded sample)" : "Walking the repository");
    const selection = selectFiles(workdir, {
      mode: limits.mode,
      maxFiles: limits.maxFiles,
      maxCandidateBytes: limits.maxCandidateBytes,
      maxFileBytes: limits.maxFileBytes,
      excludedDirs: limits.excludedDirs,
    });

    await checkpoint("parse", `Parsing ${selection.walk.candidates.length.toLocaleString("en-US")} files`);
    const result = await parseSelection(selection);

    await checkpoint("store", `Storing ${result.files.length.toLocaleString("en-US")} files`);
    const diff = await storeResult(db, { id: analysisId, organizationId: job.organizationId }, result);
    await indexAnalysis(db, { id: analysisId, organizationId: job.organizationId }, selection, result);

    await assertAlive(db, job.msgId, signal);
    const finished = await db
      .from("analyses")
      .update({
        status: "complete",
        finished_at: new Date().toISOString(),
        coverage: storedCoverage(result.coverage),
        detected_projects: result.projects,
        python_symbols: result.symbols as Json,
        python_projects: result.pythonProjects as Json,
        analysis_detail: {
          directories: result.analysis.directories,
          packages: result.analysis.packages,
          unresolvedReferences: result.analysis.unresolvedReferences,
        } as Json,
        schema_version: SCHEMA_VERSION,
        ingestion_state: diff,
        stage_message: `Mapped ${result.files.length.toLocaleString("en-US")} files and ${result.edges.length.toLocaleString("en-US")} edges${limits.mode === "large" ? " (bounded sample)" : ""}`,
      })
      .eq("id", analysisId)
      .eq("organization_id", job.organizationId);
    if (finished.error) throw new Error(`Recording completion failed: ${finished.error.message}`);

    // Proactive trigger: a complete run documents itself when the flag says
    // so. Default off on the free tier; a failure here never fails the parse.
    await maybeAutoEnqueueWiki(db, analysisId);

    return {
      files: result.files.length,
      edges: result.edges.length,
      routes: result.routes.length,
      coverage: storedCoverage(result.coverage),
      projects: result.projects,
    };
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * The analyses row is what the browser watches, so the stage is written there
 * and the existing trigger broadcasts it. A cancelled job stops before the
 * write rather than reporting progress for work nobody wants.
 */
async function setStage(
  db: Db,
  analysisId: string,
  organizationId: string,
  stage: string,
  message: string,
): Promise<void> {
  const { error } = await db
    .from("analyses")
    .update({ stage: stage as Database["public"]["Tables"]["analyses"]["Update"]["stage"], stage_message: message })
    .eq("id", analysisId)
    .eq("organization_id", organizationId);
  if (error) throw new Error(`Recording stage ${stage} failed: ${error.message}`);
}

async function assertAlive(db: Db, msgId: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AbandonedError("aborted");
  if (await isJobCancelled(db, msgId)) throw new AbandonedError("cancelled");
}

function parseArgs(argv: string[]): { concurrency?: number; types?: JobType[] } {
  const result: { concurrency?: number; types?: JobType[] } = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const [name, inlineValue] = flag.split("=", 2);
    const value = argv[i + 1];
    if (name === "--concurrency") {
      const raw = inlineValue ?? value;
      if (raw === undefined) throw new Error("--concurrency requires a positive integer");
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`--concurrency must be a positive integer, got "${value}"`);
      result.concurrency = parsed;
      if (inlineValue === undefined) i++;
    } else if (name === "--types") {
      const raw = inlineValue ?? value;
      if (raw === undefined) throw new Error("--types requires a comma-separated list");
      result.types = raw.split(",").map((t) => t.trim()).filter(Boolean) as JobType[];
      if (inlineValue === undefined) i++;
    } else {
      throw new Error(`unknown argument "${flag}"; expected --concurrency=<n> or --types=<a,b>`);
    }
  }
  return result;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { runJob as runClaimedJob };

const isEntryPoint = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isEntryPoint) await main();
