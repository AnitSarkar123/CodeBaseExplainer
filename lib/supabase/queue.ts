import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "./database.types";

/**
 * Typed wrapper over the queue RPCs in
 * supabase/migrations/20261209000000_queues.sql.
 *
 * Every state transition lives in the database, not here. This module only
 * names the calls and narrows their results, so a worker cannot invent a
 * transition the schema does not allow and two workers cannot disagree about
 * what "claimed" means.
 *
 * All of these RPCs are granted to service_role only. Pass an admin client.
 */

type Db = SupabaseClient<Database>;

export type JobType =
  | "parse"
  | "generate_wiki"
  | "generate_lesson"
  | "chat_turn"
  | "verify_citations"
  | "extract_symbols"
  | "build_call_graph"
  | "archive_analysis";

export type JobStatus =
  | "queued"
  | "claimed"
  | "running"
  | "checkpointed"
  | "completed"
  | "failed"
  | "dead_letter"
  | "cancelled";

export interface EnqueueOptions {
  analysisId?: string | null;
  priority?: number;
  delaySeconds?: number;
  maxAttempts?: number;
}

export interface EnqueueResult {
  msgId: number;
  /** True when an existing job already held this idempotency key. */
  deduplicated: boolean;
}

export interface ClaimedJob {
  msgId: number;
  organizationId: string;
  analysisId: string | null;
  jobType: JobType;
  payload: Json;
  idempotencyKey: string;
  attempts: number;
  maxAttempts: number;
  checkpoint: Json | null;
}

export type FailOutcome = "retry_scheduled" | "dead_lettered" | "unknown";

export interface FailResult {
  outcome: FailOutcome;
  retryInSeconds: number | null;
}

export interface RecoveryResult {
  requeued: number;
  deadLettered: number;
}

function fail(operation: string, message: string): never {
  throw new Error(`${operation} failed: ${message}`);
}

/**
 * Thrown when the job was cancelled or its lease was taken; never retried.
 * Shared by every runner so a runner's abandonment is recognizable by type.
 */
export class AbandonedError extends Error {
  override name = "AbandonedError";
}

/**
 * Enqueue a job. The idempotency key is the caller's, not a hash of the
 * payload: two different payloads may legitimately share a key (a re-run of
 * the same analysis), and two identical payloads may need to run twice.
 */
export async function enqueueJob(
  db: Db,
  organizationId: string,
  jobType: JobType,
  idempotencyKey: string,
  payload: Json,
  options: EnqueueOptions = {},
): Promise<EnqueueResult> {
  const { data, error } = await db.rpc("enqueue_job", {
    p_organization_id: organizationId,
    p_job_type: jobType,
    p_idempotency_key: idempotencyKey,
    p_payload: payload,
    p_analysis_id: options.analysisId ?? undefined,
    p_priority: options.priority ?? 0,
    p_delay_seconds: options.delaySeconds ?? 0,
    p_max_attempts: options.maxAttempts ?? 3,
  });

  if (error) fail("enqueue_job", error.message);

  const row = data?.[0];
  if (!row) fail("enqueue_job", "no row returned");

  return { msgId: row.msg_id, deduplicated: row.deduplicated };
}

export async function addJobDependency(
  db: Db,
  jobId: number,
  dependsOnJobId: number,
): Promise<boolean> {
  const { data, error } = await db.rpc("add_job_dependency", {
    p_job_id: jobId,
    p_depends_on_job_id: dependsOnJobId,
  });
  if (error) fail("add_job_dependency", error.message);
  return data === true;
}

/**
 * Lease the highest-priority claimable job of the given types, or null when
 * there is nothing to do. The lease is what stops a second consumer taking the
 * same job; heartbeat before it expires.
 */
export async function claimJob(
  db: Db,
  jobTypes: JobType[],
  leaseSeconds = 300,
): Promise<ClaimedJob | null> {
  const { data, error } = await db.rpc("claim_next_job", {
    p_job_types: jobTypes,
    p_lease_seconds: leaseSeconds,
  });

  if (error) fail("claim_next_job", error.message);

  const row = data?.[0];
  if (!row) return null;

  return {
    msgId: row.msg_id,
    organizationId: row.organization_id,
    analysisId: row.analysis_id,
    jobType: row.job_type as JobType,
    payload: row.payload,
    idempotencyKey: row.idempotency_key,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    checkpoint: row.checkpoint,
  };
}

/**
 * Extend the lease. Returns false when the job is no longer ours — cancelled,
 * or reclaimed after the lease expired — and the worker should stop.
 */
export async function heartbeatJob(
  db: Db,
  msgId: number,
  leaseSeconds = 300,
): Promise<boolean> {
  const { data, error } = await db.rpc("heartbeat_job", {
    p_msg_id: msgId,
    p_lease_seconds: leaseSeconds,
  });

  if (error) fail("heartbeat_job", error.message);
  return data === true;
}

/**
 * Persist progress so a retry resumes instead of restarting. Returns false when
 * the lease was lost.
 */
export async function checkpointJob(
  db: Db,
  msgId: number,
  checkpoint: Json,
): Promise<boolean> {
  const { data, error } = await db.rpc("checkpoint_job", {
    p_msg_id: msgId,
    p_checkpoint: checkpoint,
  });

  if (error) fail("checkpoint_job", error.message);
  return data === true;
}

export async function completeJob(
  db: Db,
  msgId: number,
  result: Json | null = null,
): Promise<boolean> {
  const { data, error } = await db.rpc("complete_job", {
    p_msg_id: msgId,
    p_result: result,
  });

  if (error) fail("complete_job", error.message);
  return data === true;
}

/**
 * Report a failure. The database decides whether that means a delayed retry or
 * the dead-letter queue, so every worker backs off identically.
 */
export async function failJob(
  db: Db,
  msgId: number,
  errorMessage: string,
  baseDelaySeconds = 15,
): Promise<FailResult> {
  const { data, error } = await db.rpc("fail_job", {
    p_msg_id: msgId,
    p_error: errorMessage,
    p_base_delay_seconds: baseDelaySeconds,
  });

  if (error) fail("fail_job", error.message);

  const row = data?.[0];
  if (!row) return { outcome: "unknown", retryInSeconds: null };

  return {
    outcome: row.outcome as FailOutcome,
    retryInSeconds: row.retry_in_seconds,
  };
}

export async function reserveAiTokenBudget(
  db: Db,
  provider: string,
  tokens: number,
  dailyLimit: number,
): Promise<number | null> {
  if (!Number.isInteger(tokens) || tokens < 0) {
    throw new Error("AI token reserve must be a non-negative integer");
  }
  if (!Number.isInteger(dailyLimit) || dailyLimit < 0) {
    throw new Error("AI daily limit must be a non-negative integer");
  }
  const { data, error } = await db.rpc("consume_token_budget", {
    p_provider: provider,
    p_tokens: tokens,
    p_daily_limit: dailyLimit,
  });
  if (error) fail("consume_token_budget", error.message);
  return typeof data === "number" ? data : null;
}

export async function recordAiTokenUsage(
  db: Db,
  provider: string,
  tokens: number,
): Promise<number> {
  if (!Number.isInteger(tokens) || tokens < 0) {
    throw new Error("AI token usage must be a non-negative integer");
  }
  const { data, error } = await db.rpc("record_token_usage", {
    p_provider: provider,
    p_tokens: tokens,
  });
  if (error) fail("record_token_usage", error.message);
  if (typeof data !== "number") fail("record_token_usage", "no usage total returned");
  return data;
}

/**
 * Ask a job to stop. Cooperative: a running worker notices at its next
 * cancellation check, a queued job never starts.
 */
export async function cancelJob(db: Db, msgId: number): Promise<boolean> {
  const { data, error } = await db.rpc("cancel_job", { p_msg_id: msgId });

  if (error) fail("cancel_job", error.message);
  return data === true;
}

/** Poll between steps rather than trusting a flag cached at claim time. */
export async function isJobCancelled(db: Db, msgId: number): Promise<boolean> {
  const { data, error } = await db.rpc("job_is_cancelled", { p_msg_id: msgId });

  if (error) fail("job_is_cancelled", error.message);
  return data === true;
}

/** Cron entry point: reclaim expired leases, dead-letter the exhausted ones. */
export async function recoverStaleJobs(
  db: Db,
  graceSeconds = 0,
  limit = 50,
): Promise<RecoveryResult> {
  const { data, error } = await db.rpc("recover_stale_jobs", {
    p_grace_seconds: graceSeconds,
    p_limit: limit,
  });

  if (error) fail("recover_stale_jobs", error.message);

  const row = data?.[0];
  if (!row) return { requeued: 0, deadLettered: 0 };

  return { requeued: row.requeued, deadLettered: row.dead_lettered };
}

/**
 * Read a job's row for progress reporting. Members can select their own
 * organization's rows through RLS, so this works with a user-scoped client too.
 */
export async function getJob(
  db: Db,
  msgId: number,
): Promise<Database["public"]["Tables"]["queue_jobs_meta"]["Row"] | null> {
  const { data, error } = await db
    .from("queue_jobs_meta")
    .select(
      "msg_id, organization_id, analysis_id, job_type, priority, idempotency_key, payload, status, lease_expires_at, heartbeat_at, attempts, max_attempts, last_error, checkpoint, result, created_at, started_at, completed_at",
    )
    .eq("msg_id", msgId)
    .maybeSingle();

  if (error) fail("getJob", error.message);
  return data;
}
