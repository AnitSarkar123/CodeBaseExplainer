import type { SupabaseClient } from "@supabase/supabase-js";
import { AbandonedError, checkpointJob, isJobCancelled, type ClaimedJob } from "../supabase/queue.ts";
import type { Database, Json } from "../supabase/database.types.ts";
import { loadVerificationEvidence } from "./evidence.ts";
import { verifyContent } from "./pipeline.ts";
import { saveVerificationReport } from "./store.ts";
import type { VerifyContentInput } from "./types.ts";

// The asynchronous verification stage. A verify_citations job runs after the
// content it checks has been stored: it loads fresh evidence from the parse,
// runs the deterministic + independent model checks, and records a report.
// Jobs always exit — missing content is a clean skip, never a retry loop.

type Db = SupabaseClient<Database>;

export type VerifyJobPayload = {
  analysisId: string;
  kind: "wiki" | "lesson" | "chat";
  ref: string;
  mode?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readVerifyPayload(payload: Json): VerifyJobPayload {
  if (!isRecord(payload)) throw new Error("verify payload is not an object");
  const { analysisId, kind, ref, mode } = payload;
  if (typeof analysisId !== "string" || typeof ref !== "string") {
    throw new Error("verify payload is missing analysisId or ref");
  }
  if (kind !== "wiki" && kind !== "lesson" && kind !== "chat") throw new Error(`unknown verify kind "${String(kind)}"`);
  return { analysisId, kind, ref, mode: typeof mode === "string" ? mode : undefined };
}

async function loadInput(db: Db, payload: VerifyJobPayload): Promise<VerifyContentInput | null> {
  if (payload.kind === "wiki") {
    const row = await db
      .from("wiki_sections")
      .select("body")
      .eq("analysis_id", payload.analysisId)
      .eq("section_path", payload.ref)
      .maybeSingle();
    if (row.error) throw new Error(`reading the wiki section failed: ${row.error.message}`);
    return row.data ? { kind: "wiki", ref: payload.ref, body: row.data.body } : null;
  }
  if (payload.kind === "lesson") {
    const row = await db
      .from("course_lessons")
      .select("content")
      .eq("analysis_id", payload.analysisId)
      .eq("lesson_id", payload.ref)
      .maybeSingle();
    if (row.error) throw new Error(`reading the lesson failed: ${row.error.message}`);
    if (!row.data?.content) return null;
    const lesson = row.data.content as unknown;
    const record = isRecord(lesson) ? lesson : {};
    const body = [typeof record.introduction === "string" ? record.introduction : "", typeof record.technical === "string" ? record.technical : ""]
      .filter((part) => part !== "")
      .join("\n\n");
    return { kind: "lesson", ref: payload.ref, body, lesson };
  }
  const row = await db.from("chat_messages").select("content").eq("id", payload.ref).maybeSingle();
  if (row.error) throw new Error(`reading the chat message failed: ${row.error.message}`);
  return row.data ? { kind: "chat", ref: payload.ref, body: row.data.content } : null;
}

export async function runVerifyJob(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  const payload = readVerifyPayload(job.payload);
  if (signal.aborted) throw new AbandonedError("aborted");
  if (await isJobCancelled(db, job.msgId)) throw new AbandonedError("cancelled");
  const held = await checkpointJob(db, job.msgId, { stage: "verify", message: `Verifying ${payload.kind} ${payload.ref}` });
  if (!held) throw new AbandonedError("lease expired");

  const input = await loadInput(db, payload);
  if (!input) return { skipped: true, reason: "content not found" };

  const [evidence, analysis] = await Promise.all([
    loadVerificationEvidence(db, payload.analysisId),
    db.from("analyses").select("organization_id").eq("id", payload.analysisId).maybeSingle(),
  ]);
  if (!evidence || !analysis.data) return { skipped: true, reason: "analysis evidence not available" };

  const report = await verifyContent(input, evidence, { mode: payload.mode ?? "deep" });
  await saveVerificationReport(
    db,
    { analysisId: payload.analysisId, organizationId: analysis.data.organization_id },
    report,
    payload.mode ?? "deep",
  );
  return {
    contentKind: report.contentKind,
    contentRef: report.contentRef,
    status: report.status,
    summary: report.summary as unknown as Json,
    issues: report.issues.length,
  };
}
