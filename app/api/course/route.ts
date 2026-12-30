import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { withUserDatabase } from "@/lib/db/byo";
import { createAdminSupabase } from "@/lib/supabase/admin";

import { isLiveJob, planCourseRun, planLessonRun, type RunMode } from "@/lib/course/queue";
import { readLessonRecords, readOutlineRecord } from "@/lib/course/store";
import { createServerSupabase } from "@/lib/supabase/server";

// The course API for a repository analysis.
// GET returns the generated outline, every lesson row (with its validated
// document) and the state of any active course job. POST plans a course for an
// analysis or (with a lessonId) generates one lesson on demand.

export const maxDuration = 60;

const ACTIVE = ["queued", "claimed", "running", "checkpointed"];

function isRunMode(value: unknown): value is RunMode {
  return value === "standard" || value === "deep" || value === "exhaustive";
}

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const db = await createServerSupabase();

  const analysis = await db
    .from("analyses")
    .select("id, status, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .maybeSingle();
  if (analysis.error) return NextResponse.json({ error: "reading the analysis failed" }, { status: 500 });
  if (!analysis.data || typeof analysis.data.projects?.repo_owner !== "string") {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }

  let outline = null;
  let lessons: Awaited<ReturnType<typeof readLessonRecords>> = [];
  try {
    outline = await readOutlineRecord(db, analysisId);
    lessons = await readLessonRecords(db, analysisId);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "reading the course failed" }, { status: 500 });
  }

  const jobs = await db
    .from("queue_jobs_meta")
    .select("status, payload, checkpoint, last_error, created_at, lease_expires_at")
    .eq("analysis_id", analysisId)
    .eq("job_type", "generate_lesson")
    .in("status", ACTIVE)
    .order("created_at", { ascending: false })
    .limit(20);
  if (jobs.error) return NextResponse.json({ error: "reading the course jobs failed" }, { status: 500 });

  const active = (jobs.data ?? [])
    .filter((row) => isLiveJob({ status: row.status, lease_expires_at: row.lease_expires_at, created_at: row.created_at }))
    .map((row) => {
      const payload = typeof row.payload === "object" && row.payload !== null && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : null;
      if (payload?.stage !== "outline" && payload?.stage !== "lesson") return null;
      const checkpoint = typeof row.checkpoint === "object" && row.checkpoint !== null && !Array.isArray(row.checkpoint)
        ? (row.checkpoint as Record<string, unknown>)
        : null;
      return {
        stage: payload.stage,
        lessonId: typeof payload.lessonId === "string" ? payload.lessonId : null,
        status: row.status,
        message: typeof checkpoint?.message === "string" ? checkpoint.message : null,
      };
    })
    .filter((job): job is NonNullable<typeof job> => job !== null);

  return NextResponse.json({
    repository: { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name },
    analysisStatus: analysis.data.status,
    outline: outline?.outline ?? null,
    mode: outline?.mode ?? null,
    createdAt: outline?.createdAt ?? null,
    lessons,
    jobs: active,
  });
}

export async function POST(request: Request): Promise<Response> {
  const scoped = await auth();
  if (!scoped.userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return withUserDatabase(createAdminSupabase(), scoped.userId, () => handlePost(request));
}

async function handlePost(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { analysisId?: unknown; mode?: unknown; lessonId?: unknown; force?: unknown };
  try {
    body = (await request.json()) as { analysisId?: unknown; mode?: unknown; lessonId?: unknown; force?: unknown };
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  if (typeof body.analysisId !== "string") {
    return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  }

  const member = await createServerSupabase();
  const allowed = await member.from("analyses").select("id, organization_id").eq("id", body.analysisId).maybeSingle();
  if (allowed.error) return NextResponse.json({ error: "checking access failed" }, { status: 500 });
  if (!allowed.data) return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  if (allowed.data.organization_id === null) {
    return NextResponse.json({ error: "analysis has no organization" }, { status: 409 });
  }

  const admin = createAdminSupabase();

  if (typeof body.lessonId === "string" && body.lessonId !== "") {
    const plan = await planLessonRun(admin, body.analysisId, allowed.data.organization_id, body.lessonId, body.force !== false, userId);
    return NextResponse.json({ ok: true, ...plan });
  }

  const mode: RunMode = body.mode === undefined ? "deep" : isRunMode(body.mode) ? body.mode : "deep";
  const plan = await planCourseRun(admin, body.analysisId, allowed.data.organization_id, mode, userId);
  return NextResponse.json({ ok: true, mode, ...plan });
}
