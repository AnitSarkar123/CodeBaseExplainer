import { createAdminSupabase } from "../supabase/admin.ts";
import { enqueueJob } from "../supabase/queue.ts";

/**
 * Enqueue-side glue for the pipeline.
 *
 * The parse job is the only job the request path creates today. It carries the
 * repository URL and commit so the worker never has to re-resolve them, and the
 * idempotency key is the analysis id plus the commit: re-submitting the same
 * commit is a no-op, a new commit is a new job.
 *
 * Workers are started by the queue consumer, not by this call. Enqueueing only
 * makes the job durable.
 */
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

  return enqueueJob(
    admin,
    analysis.organization_id,
    "parse",
    `parse:${analysisId}:${commitSha}`,
    { analysisId, repoUrl, commitSha },
    { analysisId, priority: 10, maxAttempts: 3 },
  );
}
