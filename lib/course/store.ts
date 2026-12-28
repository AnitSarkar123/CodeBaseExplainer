import type { Db } from "../agent/context.ts";
import type { Json } from "../supabase/database.types.ts";
import type { CourseLesson, CourseOutline } from "./schema.ts";

// Storage for repository courses. The outline replaces the analysis's previous
// outline; the lesson rows are keyed (analysis_id, lesson_id) so a re-plan
// keeps generated lessons that are still in the plan.

export type OutlineRecord = { outline: CourseOutline; mode: string; model: string; createdAt: string };

export type LessonRecord = {
  lessonId: string;
  moduleId: string;
  position: number;
  status: string;
  content: CourseLesson | null;
  model: string | null;
  contentHash: string | null;
  findings: unknown;
};

export async function readOutlineRecord(db: Db, analysisId: string): Promise<OutlineRecord | null> {
  const { data, error } = await db
    .from("course_outlines")
    .select("outline, mode, model, created_at")
    .eq("analysis_id", analysisId)
    .maybeSingle();
  if (error) throw new Error(`reading the course outline failed: ${error.message}`);
  if (!data) return null;
  return {
    outline: data.outline as unknown as CourseOutline,
    mode: data.mode,
    model: data.model,
    createdAt: data.created_at,
  };
}

export async function saveOutline(
  db: Db,
  target: { analysisId: string; organizationId: string },
  mode: string,
  outline: CourseOutline,
  model: string,
  contentHash: string,
): Promise<void> {
  const { error } = await db.from("course_outlines").upsert(
    {
      organization_id: target.organizationId,
      analysis_id: target.analysisId,
      mode,
      outline: outline as unknown as Json,
      model,
      content_hash: contentHash,
    },
    { onConflict: "analysis_id,organization_id" },
  );
  if (error) throw new Error(`saving the course outline failed: ${error.message}`);
}

export async function readLessonRecords(db: Db, analysisId: string): Promise<LessonRecord[]> {
  const { data, error } = await db
    .from("course_lessons")
    .select("lesson_id, module_id, position, status, content, model, content_hash, findings")
    .eq("analysis_id", analysisId)
    .order("position", { ascending: true });
  if (error) throw new Error(`reading the course lessons failed: ${error.message}`);
  return (data ?? []).map((row) => ({
    lessonId: row.lesson_id,
    moduleId: row.module_id,
    position: row.position,
    status: row.status,
    content: (row.content as unknown as CourseLesson | null) ?? null,
    model: row.model,
    contentHash: row.content_hash,
    findings: row.findings,
  }));
}

export async function syncLessonPlan(
  db: Db,
  analysisId: string,
  organizationId: string,
  lessons: Array<{ lessonId: string; moduleId: string; position: number }>,
): Promise<void> {
  const existing = await readLessonRecords(db, analysisId);
  const wanted = new Set(lessons.map((lesson) => lesson.lessonId));

  const stale = existing.filter((row) => !wanted.has(row.lessonId)).map((row) => row.lessonId);
  if (stale.length > 0) {
    const removed = await db.from("course_lessons").delete().eq("analysis_id", analysisId).in("lesson_id", stale);
    if (removed.error) throw new Error(`removing stale lessons failed: ${removed.error.message}`);
  }

  for (const lesson of lessons) {
    const previous = existing.find((row) => row.lessonId === lesson.lessonId);
    if (previous) {
      if (previous.moduleId === lesson.moduleId && previous.position === lesson.position) continue;
      const updated = await db
        .from("course_lessons")
        .update({ module_id: lesson.moduleId, position: lesson.position, updated_at: new Date().toISOString() })
        .eq("analysis_id", analysisId)
        .eq("lesson_id", lesson.lessonId);
      if (updated.error) throw new Error(`updating the lesson plan failed: ${updated.error.message}`);
      continue;
    }
    const inserted = await db.from("course_lessons").insert({
      organization_id: organizationId,
      analysis_id: analysisId,
      lesson_id: lesson.lessonId,
      module_id: lesson.moduleId,
      position: lesson.position,
      status: "planned",
    });
    if (inserted.error) throw new Error(`adding planned lessons failed: ${inserted.error.message}`);
  }
}

export async function saveLessonResult(
  db: Db,
  analysisId: string,
  lessonId: string,
  result: {
    status: "planned" | "generated" | "verified" | "rejected";
    content?: CourseLesson | null;
    model?: string | null;
    contentHash?: string | null;
    findings?: unknown;
  },
): Promise<void> {
  const update: {
    status: "planned" | "generated" | "verified" | "rejected";
    updated_at: string;
    content?: Json;
    model?: string | null;
    content_hash?: string | null;
    findings?: Json;
  } = {
    status: result.status,
    updated_at: new Date().toISOString(),
  };
  if (result.content !== undefined) update.content = result.content as unknown as Json;
  if (result.model !== undefined) update.model = result.model;
  if (result.contentHash !== undefined) update.content_hash = result.contentHash;
  if (result.findings !== undefined) update.findings = result.findings as unknown as Json;
  const { error } = await db
    .from("course_lessons")
    .update(update)
    .eq("analysis_id", analysisId)
    .eq("lesson_id", lessonId);
  if (error) throw new Error(`saving the lesson result failed: ${error.message}`);
}
