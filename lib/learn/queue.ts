import { randomUUID } from "node:crypto";
import type { Db } from "../agent/context.ts";
import { enqueueJob } from "../supabase/queue.ts";

// Plan-and-enqueue for Visual Learn: one generate_lesson job per analysis.
// A run still in flight is not doubled — the POST answers alreadyQueued.

const ACTIVE = ["queued", "claimed", "running", "checkpointed"] as const;

export type LearnRunPlan = { queued: boolean; alreadyQueued: boolean; msgId: number | null };

export async function planLearnRun(db: Db, analysisId: string, organizationId: string, userId?: string): Promise<LearnRunPlan> {
  const active = await db
    .from("queue_jobs_meta")
    .select("msg_id")
    .eq("analysis_id", analysisId)
    .eq("job_type", "generate_lesson")
    .in("status", [...ACTIVE])
    .limit(1);
  if (active.error) throw new Error(`checking the running lesson job failed: ${active.error.message}`);
  const running = active.data?.[0];
  if (running) return { queued: false, alreadyQueued: true, msgId: running.msg_id };

  const result = await enqueueJob(
    db,
    organizationId,
    "generate_lesson",
    `learn:${analysisId}:${randomUUID()}`,
    { analysisId, ...(userId ? { userId } : {}) },
    { analysisId, maxAttempts: 3 },
  );
  return { queued: !result.deduplicated, alreadyQueued: result.deduplicated, msgId: result.msgId };
}
