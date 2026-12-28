import type { SupabaseClient } from "@supabase/supabase-js";
import { getAiClient } from "../ai/client.ts";
import {
  AbandonedError,
  checkpointJob,
  isJobCancelled,
  type ClaimedJob,
} from "../supabase/queue.ts";
import type { Database, Json } from "../supabase/database.types.ts";
import { generateLessons } from "./generate.ts";

// One generate_lesson job: design the analysis's Visual Learn lessons from its
// stored parse. Runs in the standalone worker, like wiki sections.

type Db = SupabaseClient<Database>;

function readAnalysisId(payload: Json): string {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("lesson payload is not an object");
  }
  const { analysisId } = payload as Record<string, Json | undefined>;
  if (typeof analysisId !== "string") throw new Error("lesson payload is missing analysisId");
  return analysisId;
}

async function assertAlive(db: Db, msgId: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AbandonedError("aborted");
  if (await isJobCancelled(db, msgId)) throw new AbandonedError("cancelled");
}

export async function runLessonJob(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  const analysisId = readAnalysisId(job.payload);

  // The worker has no request-time client construction; build the singleton
  // here and fail the job loudly when no provider is configured.
  getAiClient();

  await assertAlive(db, job.msgId, signal);
  const held = await checkpointJob(db, job.msgId, {
    stage: "generate",
    message: "Designing lessons from the stored structure",
  });
  if (!held) throw new AbandonedError("lease expired");

  const result = await generateLessons(db, analysisId, signal);
  return { lessons: result.stored, droppedEdges: result.droppedEdges, model: result.model };
}
