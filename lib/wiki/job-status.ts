// Reading a wiki section's queue job as progress. The worker writes its
// current stage into the job's checkpoint; the queue keeps status and errors
// in queue_jobs_meta, which members can read through RLS. Pure and
// client-safe: the viewer feeds raw rows in, gets display state out.

export type WikiJobState = "queued" | "running" | "failed";

export type WikiJobStatus = {
  sectionPath: string;
  state: WikiJobState;
  /** Checkpoint stage of a running job, human-labelled. */
  stage: string | null;
  message: string | null;
  attempts: number;
  maxAttempts: number;
  error: string | null;
};

const RUNNING_STATES = new Set(["claimed", "running", "checkpointed"]);
const FAILED_STATES = new Set(["failed", "dead_lettered", "cancelled"]);

export function stageLabel(stage: string | null): string {
  switch (stage) {
    case "plan":
      return "planning";
    case "evidence":
      return "collecting evidence";
    case "generate":
      return "writing";
    case "verify":
      return "verifying";
    case "correct":
      return "correcting";
    case "store":
      return "storing";
    default:
      return stage ?? "queued";
  }
}

/**
 * One queue row for a generate_wiki job, narrowed. The payload crosses a
 * boundary, so it's checked: a row whose payload doesn't name a section is
 * dropped rather than displayed.
 */
export function readWikiJobStatus(row: {
  payload: unknown;
  status: unknown;
  checkpoint: unknown;
  attempts: unknown;
  max_attempts: unknown;
  last_error: unknown;
}): WikiJobStatus | null {
  if (typeof row.payload !== "object" || row.payload === null) return null;
  const sectionPath = Reflect.get(row.payload, "sectionPath");
  if (typeof sectionPath !== "string") return null;

  const status = typeof row.status === "string" ? row.status : "";
  const state: WikiJobState = FAILED_STATES.has(status)
    ? "failed"
    : RUNNING_STATES.has(status)
      ? "running"
      : "queued";

  let stage: string | null = null;
  let message: string | null = null;
  if (typeof row.checkpoint === "object" && row.checkpoint !== null) {
    const rawStage = Reflect.get(row.checkpoint, "stage");
    if (typeof rawStage === "string") stage = rawStage;
    const rawMessage = Reflect.get(row.checkpoint, "message");
    if (typeof rawMessage === "string") message = rawMessage;
  }

  const error = typeof row.last_error === "string" && row.last_error !== "" ? row.last_error : null;
  return {
    sectionPath,
    state,
    stage: state === "running" ? stage : null,
    message: state === "running" ? message : null,
    attempts: typeof row.attempts === "number" ? row.attempts : 0,
    maxAttempts: typeof row.max_attempts === "number" ? row.max_attempts : 0,
    error: state === "failed" ? error : null,
  };
}
