import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAiClient } from "../ai/client.ts";
import { AbandonedError, checkpointJob, enqueueJob, isJobCancelled, type ClaimedJob } from "../supabase/queue.ts";
import type { Database, Json } from "../supabase/database.types.ts";
import { loadStructure } from "../wiki/evidence.ts";
import { buildGrounding, buildLessonEvidence, buildOutlineEvidence, loadWikiDigest } from "./evidence.ts";
import { attachCodeSource, correctLessonDocument, generateLesson, generateOutline, verifyLessonClaims } from "./generate.ts";
import { enqueueLessonJobs, MODE_LESSON_CAP, type RunMode } from "./queue.ts";
import type { CourseLessonPlan } from "./schema.ts";
import { readLessonRecords, readOutlineRecord, saveLessonResult, saveOutline, syncLessonPlan } from "./store.ts";

// Worker handlers for the course pipeline. One generate_lesson job is either
// the outline stage (plan the course and fan out bounded lesson jobs) or one
// lesson stage (generate → verify claims → correct → save).

type Db = SupabaseClient<Database>;

export type CourseJobPayload =
  | { stage: "outline"; analysisId: string; mode: RunMode; userId?: string }
  | { stage: "lesson"; analysisId: string; lessonId: string; force: boolean; userId?: string };

export function isCourseJobPayload(payload: Json): payload is Json & CourseJobPayload {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const value = payload as Record<string, Json | undefined>;
  return (value.stage === "outline" || value.stage === "lesson") && typeof value.analysisId === "string";
}

function readPayload(payload: Json): CourseJobPayload {
  if (!isCourseJobPayload(payload)) throw new Error("course payload is not valid");
  const value = payload as unknown as Record<string, unknown>;
  const analysisId = value.analysisId as string;
  if (value.stage === "outline") {
    const mode = value.mode;
    if (mode !== "standard" && mode !== "deep" && mode !== "exhaustive") throw new Error(`unknown course mode "${String(mode)}"`);
    return { stage: "outline", analysisId, mode, userId: typeof value.userId === "string" ? value.userId : undefined };
  }
  if (typeof value.lessonId !== "string") throw new Error("lesson payload is missing lessonId");
  return { stage: "lesson", analysisId, lessonId: value.lessonId, force: value.force === true, userId: typeof value.userId === "string" ? value.userId : undefined };
}

async function assertAlive(db: Db, msgId: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AbandonedError("aborted");
  if (await isJobCancelled(db, msgId)) throw new AbandonedError("cancelled");
}

async function checkpoint(db: Db, msgId: number, signal: AbortSignal, stage: string, message: string): Promise<void> {
  await assertAlive(db, msgId, signal);
  const held = await checkpointJob(db, msgId, { stage, message });
  if (!held) throw new AbandonedError("lease expired");
}

function hashOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function runCourseJob(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  // The worker has no request-time client construction; load the singleton and
  // fail loudly when no provider is configured.
  getAiClient();
  const payload = readPayload(job.payload);
  if (payload.stage === "outline") return runOutlineStage(db, job, signal, payload);
  return runLessonStage(db, job, signal, payload);
}

async function runOutlineStage(
  db: Db,
  job: ClaimedJob,
  signal: AbortSignal,
  payload: Extract<CourseJobPayload, { stage: "outline" }>,
): Promise<Json> {
  await checkpoint(db, job.msgId, signal, "outline", "Reading the stored structure");
  const structure = await loadStructure(db, payload.analysisId);
  const grounding = buildGrounding(structure);
  const wiki = await loadWikiDigest(db, payload.analysisId);

  await checkpoint(db, job.msgId, signal, "outline", "Designing the course outline");
  const evidence = buildOutlineEvidence(structure, wiki);
  const generated = await generateOutline(evidence, grounding, payload.mode);
  await assertAlive(db, job.msgId, signal);

  await saveOutline(
    db,
    { analysisId: payload.analysisId, organizationId: structure.organizationId },
    payload.mode,
    generated.outline,
    generated.model,
    hashOf(generated.outline),
  );

  // One job per lesson, capped per mode; the worker's lane count bounds the
  // parallelism, and active jobs for the same lesson are never doubled.
  const planned: Array<{ lessonId: string; moduleId: string; position: number }> = [];
  let position = 0;
  for (const chapter of generated.outline.modules) {
    for (const lesson of chapter.lessons) {
      planned.push({ lessonId: lesson.id, moduleId: chapter.id, position: position++ });
    }
  }
  const intended = planned.slice(0, MODE_LESSON_CAP[payload.mode]);
  await syncLessonPlan(db, payload.analysisId, structure.organizationId, intended);
  const queued = await enqueueLessonJobs(db, structure.organizationId, payload.analysisId, intended.map((lesson) => lesson.lessonId), false, payload.userId);

  return {
    stage: "outline",
    lessons: intended.length,
    queued: queued.queued,
    skipped: queued.skipped,
    dropped: generated.dropped.length,
    corrected: generated.corrected,
    model: generated.model,
  };
}

function findPlan(modules: Array<{ id: string; title: string; summary: string; lessons: CourseLessonPlan[] }>, lessonId: string): CourseLessonPlan | null {
  for (const chapter of modules) {
    for (const lesson of chapter.lessons) if (lesson.id === lessonId) return lesson;
  }
  return null;
}

async function runLessonStage(
  db: Db,
  job: ClaimedJob,
  signal: AbortSignal,
  payload: Extract<CourseJobPayload, { stage: "lesson" }>,
): Promise<Json> {
  await checkpoint(db, job.msgId, signal, "generate", "Reading the lesson plan");
  const record = await readOutlineRecord(db, payload.analysisId);
  if (!record) throw new Error("the course outline has not been generated yet");
  const plan = findPlan(record.outline.modules, payload.lessonId);
  if (!plan) throw new Error(`lesson ${payload.lessonId} is not part of the course outline`);

  const structure = await loadStructure(db, payload.analysisId);
  const grounding = buildGrounding(structure);
  const wiki = await loadWikiDigest(db, payload.analysisId);
  const evidence = buildLessonEvidence(structure, plan, wiki);
  const evidenceHash = hashOf(evidence);

  // Cache: identical evidence and a verified lesson answer without a model call.
  const existing = (await readLessonRecords(db, payload.analysisId)).find((row) => row.lessonId === payload.lessonId);
  if (!payload.force && existing?.status === "verified" && existing.contentHash === evidenceHash && existing.content) {
    return { stage: "lesson", lessonId: payload.lessonId, cached: true };
  }

  try {
    await checkpoint(db, job.msgId, signal, "generate", `Writing ${plan.title}`);
    const first = await generateLesson(evidence, grounding, plan);
    let lesson = first.lesson;
    let model = first.model;
    let corrected = first.corrected;

    await checkpoint(db, job.msgId, signal, "verify", `Verifying claims for ${plan.title}`);
    let findings = await verifyLessonClaims(evidence, lesson);
    if (findings.length > 0) {
      await checkpoint(db, job.msgId, signal, "correct", `Correcting unsupported claims for ${plan.title}`);
      const retry = await correctLessonDocument(evidence, grounding, plan, lesson, findings);
      lesson = retry.lesson;
      model = retry.model;
      corrected = true;
      findings = await verifyLessonClaims(evidence, lesson);
    }

    await assertAlive(db, job.msgId, signal);
    const withCode = await attachCodeSource(db, structure, payload.analysisId, lesson);
    const status = findings.length === 0 ? "verified" : "generated";
    await saveLessonResult(db, payload.analysisId, payload.lessonId, {
      status,
      content: withCode,
      model,
      contentHash: evidenceHash,
      findings,
    });
    // Asynchronous independent verification of the stored lesson document.
    try {
      await enqueueJob(
        db,
        structure.organizationId,
        "verify_citations",
        `verify:lesson:${payload.analysisId}:${payload.lessonId}:${Date.now()}`,
        { analysisId: payload.analysisId, kind: "lesson", ref: payload.lessonId, mode: "deep", ...(payload.userId ? { userId: payload.userId } : {}) },
        { analysisId: payload.analysisId, maxAttempts: 1 },
      );
    } catch {
      // Verification is additive; a failed enqueue never fails the lesson.
    }
    return { stage: "lesson", lessonId: payload.lessonId, status, corrected, unsupportedClaims: findings.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await saveLessonResult(db, payload.analysisId, payload.lessonId, {
      status: "rejected",
      findings: [{ claim: "", reason: message }],
    });
    throw error;
  }
}
