import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { withUserDatabase } from "@/lib/db/byo";
import { createAdminSupabase } from "@/lib/supabase/admin";

import { createServerSupabase } from "@/lib/supabase/server";
import { readWikiJobStatus, type WikiJobStatus } from "@/lib/wiki/job-status";
import { isWikiMode } from "@/lib/wiki/modes";
import { planWikiRun, regenerateSection } from "@/lib/wiki/queue";
import { readMetrics, readSections } from "@/lib/wiki/store";

// GET returns everything the docs reader needs in one round trip: the stored
// sections, the run's metrics, the repository identity, and whether a newer
// analysis of the same project exists (stale documentation). All reads go
// through the member client, so RLS decides what a member may see.
//
// POST plans a run for the whole analysis, or — with a sectionPath — clears
// and re-enqueues a single section. Enqueue RPCs are service_role only, so
// membership is checked through RLS first and the admin client does the
// enqueueing, the same pattern as the parse enqueue.

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const db = await createServerSupabase();

  const analysis = await db
    .from("analyses")
    .select("project_id, commit_sha, created_at, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .maybeSingle();
  if (analysis.error) return NextResponse.json({ error: "reading the analysis failed" }, { status: 500 });
  if (!analysis.data || typeof analysis.data.projects?.repo_owner !== "string") {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }

  // Stale means: a newer complete analysis of the same project exists. The
  // docs still render — they describe the commit they name — but the reader
  // is told, clearly, that the repository has moved on.
  const newer = await db
    .from("analyses")
    .select("id, commit_sha, created_at")
    .eq("project_id", analysis.data.project_id)
    .eq("status", "complete")
    .gt("created_at", analysis.data.created_at)
    .order("created_at", { ascending: false })
    .limit(1);
  if (newer.error) return NextResponse.json({ error: "checking for newer analyses failed" }, { status: 500 });

  // The live half of progress: every wiki job still in the queue for this
  // analysis, with the stage the worker last checkpointed. Finished jobs are
  // left out — the stored sections are their record.
  const [sections, metrics, jobs] = await Promise.all([
    readSections(db, analysisId),
    readMetrics(db, analysisId),
    db
      .from("queue_jobs_meta")
      .select("payload, status, checkpoint, attempts, max_attempts, last_error")
      .eq("analysis_id", analysisId)
      .eq("job_type", "generate_wiki")
      .in("status", ["queued", "claimed", "running", "checkpointed", "failed", "dead_lettered"]),
  ]);
  if (jobs.error) return NextResponse.json({ error: "reading the wiki jobs failed" }, { status: 500 });

  const statuses = (jobs.data ?? [])
    .map(readWikiJobStatus)
    .filter((status): status is WikiJobStatus => status !== null);

  return NextResponse.json({
    repository: { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name },
    commitSha: analysis.data.commit_sha,
    sections,
    metrics,
    jobs: statuses,
    stale: newer.data?.[0] ?? null,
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
  let body: { analysisId?: unknown; mode?: unknown; sectionPath?: unknown };
  try {
    body = (await request.json()) as { analysisId?: unknown; mode?: unknown; sectionPath?: unknown };
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  if (typeof body.analysisId !== "string") {
    return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  }

  const member = await createServerSupabase();
  const allowed = await member.from("analyses").select("id").eq("id", body.analysisId).maybeSingle();
  if (allowed.error) return NextResponse.json({ error: "checking access failed" }, { status: 500 });
  if (!allowed.data) return NextResponse.json({ error: "analysis not found" }, { status: 404 });

  const admin = createAdminSupabase();

  if (typeof body.sectionPath === "string") {
    const result = await regenerateSection(admin, body.analysisId, body.sectionPath, userId);
    return NextResponse.json({ ok: true, ...result });
  }

  // Standard is the manual default: the middle depth, not the free-tier floor.
  const mode = body.mode === undefined ? "standard" : body.mode;
  if (!isWikiMode(mode)) {
    return NextResponse.json({ error: "mode must be quick, standard, deep or exhaustive" }, { status: 400 });
  }
  const plan = await planWikiRun(admin, body.analysisId, mode, userId);
  return NextResponse.json({
    ok: true,
    mode: plan.mode,
    queuedNow: plan.queuedNow,
    alreadyQueued: plan.alreadyQueued,
    diagrams: plan.diagrams,
    pruned: plan.pruned,
    skippedTemplates: plan.skippedTemplates,
    sections: plan.sections,
  });
}
