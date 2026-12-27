import { randomUUID } from "node:crypto";
import { createAdminSupabase } from "../supabase/admin.ts";
import { cancelJob, enqueueJob, getJob } from "../supabase/queue.ts";

// Enqueue-side glue for the pipeline.
//
// The parse job is the only job the request path creates today. It carries the
// repository URL and commit so the worker never has to re-resolve them.
//
// Idempotency is "don't run the same commit twice at once", not "never run it
// again": the plain key deduplicates while a run is queued or in flight, but a
// finished, failed, cancelled or dead-lettered job leaves its key burned. A
// re-run then gets a fresh key, because a silent no-op would leave the
// analysis sitting at "starting" with nothing in the queue to claim it.

// These are queue_jobs_meta.status values — note the queue spells the
// dead-letter state "dead_letter", while the fail RPC's *outcome* string is
// "dead_lettered". Matching on the outcome name silently matches nothing.
const TERMINAL = new Set(["completed", "failed", "dead_letter", "cancelled"]);

const LIVE_PARSE = ["queued", "claimed", "running", "checkpointed"] as const;

/**
 * A parse run owns the analysis row it writes; two of them concurrently would
 * delete each other's files mid-store. So before a run is enqueued, every live
 * parse job for the analysis — queued or mid-flight — is asked to stop. The
 * running one notices at its next cancellation check and abandons; the row is
 * then the new run's to claim.
 */
async function cancelLiveParseJobs(admin: ReturnType<typeof createAdminSupabase>, analysisId: string): Promise<number> {
  const { data, error } = await admin
    .from("queue_jobs_meta")
    .select("msg_id")
    .eq("analysis_id", analysisId)
    .eq("job_type", "parse")
    .in("status", [...LIVE_PARSE]);
  if (error) throw new Error(`Finding live parse jobs failed: ${error.message}`);
  let cancelled = 0;
  for (const row of data ?? []) {
    if (await cancelJob(admin, row.msg_id)) cancelled++;
  }
  return cancelled;
}

export async function enqueueParseJob(
  analysisId: string,
  repoUrl: string,
  commitSha: string,
): Promise<{ msgId: number; deduplicated: boolean }> {
  const admin = createAdminSupabase();

  const { data: analysis, error } = await admin
    .from("analyses")
    .select("organization_id")
    .eq("id", analysisId)
    .maybeSingle();

  if (error) throw new Error(`Reading analysis ${analysisId} failed: ${error.message}`);
  if (!analysis) throw new Error(`Analysis ${analysisId} does not exist`);

  const enqueue = (key: string) =>
    enqueueJob(
      admin,
      analysis.organization_id,
      "parse",
      key,
      { analysisId, repoUrl, commitSha },
      // Five attempts, not three: transient network failures against GitHub
      // and Supabase are the common case on a flaky connection, and each
      // retry resumes from the archive download, not from scratch.
      { analysisId, priority: 10, maxAttempts: 5 },
    );

  await cancelLiveParseJobs(admin, analysisId);

  const result = await enqueue(`parse:${analysisId}:${commitSha}`);
  if (!result.deduplicated) return result;

  // Deduplicated: fine while the existing run is still pending, but if that
  // run is over, its key must not block the next one.
  const existing = await getJob(admin, result.msgId);
  if (existing && TERMINAL.has(existing.status)) {
    return enqueue(`parse:${analysisId}:${commitSha}:${randomUUID()}`);
  }
  return result;
}
