import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { withUserDatabase } from "@/lib/db/byo";
import { createAdminSupabase } from "@/lib/supabase/admin";

import { createServerSupabase } from "@/lib/supabase/server";
import { applyProgressPatch, rowToProgress, type ProgressPatch } from "@/lib/tutor/progress";
import { TUTOR_LEVELS } from "@/lib/tutor/schema";

// The tutor progress API. Reads and writes are scoped by RLS to the signed-in
// learner (owner = JWT subject) inside their organization, so one learner can
// never see or change another's progress.

export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const db = await createServerSupabase();
  const row = await db
    .from("tutor_progress")
    .select("level, completed_lessons, bookmarks, quiz_results, weak_concepts, last_result, updated_at")
    .eq("analysis_id", analysisId)
    .eq("user_id", userId)
    .maybeSingle();
  if (row.error) return NextResponse.json({ error: "reading progress failed" }, { status: 500 });
  return NextResponse.json({ progress: rowToProgress(row.data ?? null), lastResult: row.data?.last_result ?? null });
}

function readPatch(input: unknown): ProgressPatch | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const patch: ProgressPatch = {};
  if (typeof raw.level === "string" && (TUTOR_LEVELS as readonly string[]).includes(raw.level)) {
    patch.level = raw.level as ProgressPatch["level"];
  }
  if (typeof raw.complete === "string") patch.complete = raw.complete;
  if (typeof raw.uncomplete === "string") patch.uncomplete = raw.uncomplete;
  if (typeof raw.bookmark === "string") patch.bookmark = raw.bookmark;
  if (typeof raw.unbookmark === "string") patch.unbookmark = raw.unbookmark;
  if (typeof raw.resolveWeak === "string") patch.resolveWeak = raw.resolveWeak;
  if (typeof raw.quiz === "object" && raw.quiz !== null && !Array.isArray(raw.quiz)) {
    const quiz = raw.quiz as Record<string, unknown>;
    if (typeof quiz.concept === "string" && typeof quiz.correct === "boolean") {
      patch.quiz = {
        lessonId: typeof quiz.lessonId === "string" ? quiz.lessonId : "",
        concept: quiz.concept,
        correct: quiz.correct,
      };
    }
  }
  return patch;
}

export async function POST(request: Request): Promise<Response> {
  const scoped = await auth();
  if (!scoped.userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return withUserDatabase(createAdminSupabase(), scoped.userId, () => handlePost(request));
}

async function handlePost(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  const analysisId = body.analysisId;
  if (typeof analysisId !== "string" || analysisId === "") {
    return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  }
  const patch = readPatch(body.patch);
  if (!patch) return NextResponse.json({ error: "patch is required" }, { status: 400 });

  const db = await createServerSupabase();
  const analysis = await db.from("analyses").select("id, organization_id").eq("id", analysisId).maybeSingle();
  if (analysis.error) return NextResponse.json({ error: "reading the analysis failed" }, { status: 500 });
  if (!analysis.data || analysis.data.organization_id === null) {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }

  const current = await db
    .from("tutor_progress")
    .select("level, completed_lessons, bookmarks, quiz_results, weak_concepts, updated_at")
    .eq("analysis_id", analysisId)
    .eq("user_id", userId)
    .maybeSingle();
  if (current.error) return NextResponse.json({ error: "reading progress failed" }, { status: 500 });

  const next = applyProgressPatch(rowToProgress(current.data ?? null), patch);
  const saved = await db.from("tutor_progress").upsert(
    {
      organization_id: analysis.data.organization_id,
      user_id: userId,
      analysis_id: analysisId,
      level: next.level,
      completed_lessons: next.completedLessons,
      bookmarks: next.bookmarks,
      quiz_results: next.quizResults,
      weak_concepts: next.weakConcepts,
      updated_at: next.updatedAt,
    },
    { onConflict: "analysis_id,user_id" },
  );
  if (saved.error) return NextResponse.json({ error: "saving progress failed" }, { status: 500 });
  return NextResponse.json({ progress: next });
}
