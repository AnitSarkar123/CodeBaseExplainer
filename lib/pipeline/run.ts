import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSelection, selectFiles } from "../parser/index.ts";
import { SCHEMA_VERSION } from "../parser/types.ts";
import type { Database, Enums, Json } from "../supabase/database.types.ts";
import { downloadArchive, estimateRepository, resolveRefCommit, type Repository } from "./github.ts";
import { STALE_AFTER_MS } from "./stages.ts";
import { indexAnalysis } from "../retrieval/index.ts";
import { storeResult, storedCoverage } from "./store.ts";
import { enqueueParseJob } from "./queue.ts";
import { limitsForEstimate } from "./limits.ts";
import { maybeAutoEnqueueWiki } from "../wiki/queue.ts";

type Db = SupabaseClient<Database>;
type Stage = Enums<"analysis_stage">;

export class AlreadyRunningError extends Error {
  override name = "AlreadyRunningError";
}

export class SupersededError extends Error {
  override name = "SupersededError";
}

/**
 * claimedStartedAt is this run's own claim on the row. Every later write is
 * scoped to it, so a stale run that was taken over can't change the row the
 * newer run now owns.
 */
export type ClaimedRun = {
  analysisId: string;
  organizationId: string;
  repository: Repository;
  claimedStartedAt: string;
  refName: string;
  refType: "branch" | "tag" | "commit";
};

/**
 * Enqueue a parse job for the analysis. The actual work runs in the Edge Function worker.
 */
export async function runAnalysis(db: Db, analysisId: string): Promise<void> {
  const { data: analysis } = await db
    .from("analyses")
    .select("organization_id, commit_sha, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .single();
  
  if (!analysis || !analysis.commit_sha) {
    throw new Error("Analysis not ready for parsing");
  }

  const repoUrl = `https://github.com/${analysis.projects.repo_owner}/${analysis.projects.repo_name}`;
  await enqueueParseJob(analysisId, repoUrl, analysis.commit_sha);
}

// Everything after the claim. Any failure, in any stage, ends with the row
// marked failed with its reason, in the stage it happened in.
export async function continueRun(db: Db, claimed: ClaimedRun): Promise<void> {
  const { analysisId, organizationId, repository } = claimed;
  let workdir: string | null = null;
  try {
    workdir = await mkdtemp(path.join(tmpdir(), "cartograph-"));
    await enter(db, claimed, "fetch", `Resolving ${claimed.refType} ${claimed.refName} of ${repository.owner}/${repository.name}`);
    const sha = await resolveRefCommit(repository, claimed.refName);
    const metadata = await estimateRepository(repository);
    const limits = limitsForEstimate(metadata.estimatedSizeBytes);
    if (metadata.estimatedSizeBytes > limits.hardMaxRepoBytes) {
      throw new Error(
        `${repository.owner}/${repository.name} is over ${Math.round(limits.hardMaxRepoBytes / 1024 / 1024)} MB even for bounded sampling; use the standalone worker with a higher ANALYSIS_MAX_* budget`,
      );
    }
    await update(db, claimed, {
      commit_sha: sha,
      estimated_repo_bytes: metadata.estimatedSizeBytes,
      stage_message: `Downloading ${repository.owner}/${repository.name} at ${sha.slice(0, 7)}`,
    });
    await downloadArchive(repository, sha, workdir, { limits });

    await enter(
      db,
      claimed,
      "select",
      limits.mode === "large"
        ? "Walking the repository (large mode: bounded sample)"
        : "Walking the repository for source files",
    );
    const selection = selectFiles(workdir, {
      mode: limits.mode,
      maxFiles: limits.maxFiles,
      maxCandidateBytes: limits.maxCandidateBytes,
      maxFileBytes: limits.maxFileBytes,
      excludedDirs: limits.excludedDirs,
    });

    const { candidates, skipped } = selection.walk;
    await enter(db, claimed, "parse", `Parsing ${count(candidates.length, "file")}${skipped.length ? `, ${skipped.length} skipped` : ""}`);
    const result = await parseSelection(selection);

    await enter(
      db,
      claimed,
      "store",
      `Storing ${count(result.coverage.files.found, "file")}, ${count(result.edges.length, "edge")} and ${count(result.routes.length, "route")}`,
    );
    const diff = await storeResult(db, { id: analysisId, organizationId }, result);
    await indexAnalysis(db, { id: analysisId, organizationId }, selection, result);

    await update(db, claimed, {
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
      stage_message: `Mapped ${count(result.files.length, "file")} and ${count(result.edges.length, "edge")}${limits.mode === "large" ? " (bounded sample)" : ""}`,
    });

    // Proactive trigger, same as the standalone worker's completion path.
    // A failure to enqueue never fails the analysis that just finished.
    await maybeAutoEnqueueWiki(db, analysisId);
  } catch (error) {
    // A newer run owns the row now; its outcome is the one to record.
    if (error instanceof SupersededError) throw error;
    // The stage stays where it was, so the row says where the run stopped.
    const message = error instanceof Error ? error.message : String(error);
    const failed = await db
      .from("analyses")
      .update({ status: "failed", error: message, finished_at: new Date().toISOString() })
      .eq("id", analysisId)
      .eq("started_at", claimed.claimedStartedAt);
    if (failed.error) {
      throw new Error(`Run failed (${message}), and recording the failure failed too: ${failed.error.message}`, { cause: error });
    }
    throw error;
  } finally {
    if (workdir) await rm(workdir, { recursive: true, force: true });
  }
}

// Moves the row to running and clears the last run's outcome in one update, so
// two runs of the same analysis can't overlap. A stale run can be taken over.
// Separate from the rest so a request can claim before it responds, and the
// page it lands on already says the run has started.
export async function claimAnalysis(db: Db, analysisId: string): Promise<ClaimedRun> {
  const staleBefore = new Date(Date.now() - STALE_AFTER_MS).toISOString();
  const { data, error } = await db
    .from("analyses")
    .update({
      status: "running",
      stage: "fetch",
      stage_message: "Starting",
      started_at: new Date().toISOString(),
      finished_at: null,
      error: null,
      coverage: null,
      detected_projects: null,
      schema_version: null,
    })
    .eq("id", analysisId)
    .or(`status.neq.running,started_at.lt.${staleBefore}`)
    .select("organization_id, started_at, ref_name, ref_type, projects!inner(repo_owner, repo_name)")
    .maybeSingle();
  if (error) throw new Error(`Starting analysis ${analysisId} failed: ${error.message}`);
  if (!data) throw new AlreadyRunningError(`Analysis ${analysisId} is already running, or doesn't exist`);
  // The claim just set it, so a null here means the update didn't do what it says.
  if (!data.started_at) throw new Error(`Starting analysis ${analysisId} left it without a start time`);
  return {
    analysisId,
    organizationId: data.organization_id,
    repository: { owner: data.projects.repo_owner, name: data.projects.repo_name },
    // As the database stored it, so matching on it later compares like with like.
    claimedStartedAt: data.started_at,
    refName: data.ref_name,
    refType: data.ref_type as "branch" | "tag" | "commit",
  };
}

async function enter(db: Db, claimed: ClaimedRun, stage: Stage, message: string): Promise<void> {
  await update(db, claimed, { stage, stage_message: message });
}

// No row matched means a newer run has claimed the analysis, so this one stops.
async function update(db: Db, claimed: ClaimedRun, values: Database["public"]["Tables"]["analyses"]["Update"]): Promise<void> {
  const { data, error } = await db
    .from("analyses")
    .update(values)
    .eq("id", claimed.analysisId)
    .eq("started_at", claimed.claimedStartedAt)
    .select("id");
  if (error) throw new Error(`Updating analysis ${claimed.analysisId} failed: ${error.message}`);
  if (data.length === 0) throw new SupersededError(`Analysis ${claimed.analysisId} was taken over by a newer run`);
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
}
