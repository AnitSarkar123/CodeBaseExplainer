import { randomUUID } from "node:crypto";
import type { Db } from "../agent/context.ts";
import { enqueueJob } from "../supabase/queue.ts";

// Enqueue helpers for the course pipeline. Everything runs as generate_lesson
// jobs (the queue type already exists) with a "stage" in the payload: the
// outline job plans and fans out one bounded batch of lesson jobs, and each
// lesson job runs generation → verification → correction in the worker.

export type RunMode = "standard" | "deep" | "exhaustive";

/** How many lessons a course run may generate, per mode. */
export const MODE_LESSON_CAP: Record<RunMode, number> = {
  standard: 6,
  deep: 10,
  exhaustive: 16,
};

const ACTIVE = ["queued", "claimed", "running", "checkpointed"];

type ActiveJob = { msg_id: number; payload: unknown };

/** A queued job whose worker never picks it up must not block the UI for ever. */
const QUEUED_TTL_MS = 10 * 60_000;

export function isLiveJob(
  row: { status: string; lease_expires_at: string | null; created_at: string },
  now = Date.now(),
): boolean {
  const lease = row.lease_expires_at ? Date.parse(row.lease_expires_at) : Number.NaN;
  if (row.status === "queued") {
    const created = Date.parse(row.created_at);
    if (Number.isFinite(lease) && lease > now) return true;
    return Number.isFinite(created) && now - created < QUEUED_TTL_MS;
  }
  // claimed / running / checkpointed: only a live lease means a worker is on it.
  return Number.isFinite(lease) && lease > now;
}

async function activeJobs(db: Db, analysisId: string): Promise<ActiveJob[]> {
  const { data, error } = await db
    .from("queue_jobs_meta")
    .select("msg_id, payload, status, lease_expires_at, created_at")
    .eq("analysis_id", analysisId)
    .eq("job_type", "generate_lesson")
    .in("status", ACTIVE);
  if (error) throw new Error(`checking the active course jobs failed: ${error.message}`);
  return (data ?? [])
    .filter((row) => isLiveJob({ status: row.status, lease_expires_at: row.lease_expires_at, created_at: row.created_at }))
    .map((row) => ({ msg_id: row.msg_id, payload: row.payload }));
}

function payloadOf(job: ActiveJob): Record<string, unknown> | null {
  return typeof job.payload === "object" && job.payload !== null && !Array.isArray(job.payload)
    ? (job.payload as Record<string, unknown>)
    : null;
}

export type PlanResult = { queued: boolean; alreadyQueued: boolean; msgId: number | null };

export async function planCourseRun(db: Db, analysisId: string, organizationId: string, mode: RunMode, userId?: string): Promise<PlanResult> {
  const active = await activeJobs(db, analysisId);
  const outline = active.find((job) => payloadOf(job)?.stage === "outline");
  if (outline) return { queued: false, alreadyQueued: true, msgId: outline.msg_id };

  const result = await enqueueJob(
    db,
    organizationId,
    "generate_lesson",
    `course-outline:${analysisId}:${randomUUID()}`,
    { stage: "outline", analysisId, mode, ...(userId ? { userId } : {}) },
    { analysisId, priority: 2, maxAttempts: 2 },
  );
  return { queued: !result.deduplicated, alreadyQueued: result.deduplicated, msgId: result.msgId };
}

export async function enqueueLessonJobs(
  db: Db,
  organizationId: string,
  analysisId: string,
  lessonIds: string[],
  force = false,
  userId?: string,
): Promise<{ queued: number; skipped: number }> {
  const active = await activeJobs(db, analysisId);
  const activeLessonIds = new Set(
    active.map((job) => payloadOf(job)).filter((payload) => payload?.stage === "lesson").map((payload) => payload?.lessonId),
  );
  let queued = 0;
  let skipped = 0;
  for (const lessonId of lessonIds) {
    if (activeLessonIds.has(lessonId)) {
      skipped += 1;
      continue;
    }
    await enqueueJob(
      db,
      organizationId,
      "generate_lesson",
      `course-lesson:${analysisId}:${lessonId}:${randomUUID()}`,
      { stage: "lesson", analysisId, lessonId, force, ...(userId ? { userId } : {}) },
      { analysisId, priority: 1, maxAttempts: 2 },
    );
    queued += 1;
  }
  return { queued, skipped };
}

export async function planLessonRun(
  db: Db,
  analysisId: string,
  organizationId: string,
  lessonId: string,
  force = true,
  userId?: string,
): Promise<PlanResult> {
  const result = await enqueueLessonJobs(db, organizationId, analysisId, [lessonId], force, userId);
  return { queued: result.queued > 0, alreadyQueued: result.skipped > 0, msgId: null };
}
