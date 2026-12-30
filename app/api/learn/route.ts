import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { withUserDatabase } from "@/lib/db/byo";
import { createAdminSupabase } from "@/lib/supabase/admin";

import { planLearnRun } from "@/lib/learn/queue";
import { readLessons } from "@/lib/learn/store";
import { createServerSupabase } from "@/lib/supabase/server";

// GET returns the analysis's generated Visual Learn lessons plus the state of
// any generation job, in one round trip. Reads go through the member client so
// RLS decides what is visible. POST enqueues one generate_lesson job for the
// analysis; the worker writes the rows, the page polls this route.

export const maxDuration = 60;

const ACTIVE = ["queued", "claimed", "running", "checkpointed"];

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

  const [lessons, jobs] = await Promise.all([
    readLessons(db, analysisId),
    db
      .from("queue_jobs_meta")
      .select("status, checkpoint, last_error, created_at")
      .eq("analysis_id", analysisId)
      .eq("job_type", "generate_lesson")
      .order("created_at", { ascending: false })
      .limit(1),
  ]);
  if (jobs.error) return NextResponse.json({ error: "reading the lesson job failed" }, { status: 500 });

  const latest = jobs.data?.[0] ?? null;
  const checkpoint = latest && typeof latest.checkpoint === "object" && latest.checkpoint !== null && !Array.isArray(latest.checkpoint)
    ? (latest.checkpoint as Record<string, unknown>)
    : null;

  return NextResponse.json({
    repository: { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name },
    analysisStatus: analysis.data.status,
    lessons,
    job: latest
      ? {
          status: latest.status,
          active: ACTIVE.includes(latest.status),
          stage: typeof checkpoint?.stage === "string" ? checkpoint.stage : null,
          message: typeof checkpoint?.message === "string" ? checkpoint.message : null,
          error: latest.last_error,
        }
      : null,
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

  let body: { analysisId?: unknown };
  try {
    body = (await request.json()) as { analysisId?: unknown };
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
  const plan = await planLearnRun(admin, body.analysisId, allowed.data.organization_id, userId);
  return NextResponse.json({ ok: true, ...plan });
}
