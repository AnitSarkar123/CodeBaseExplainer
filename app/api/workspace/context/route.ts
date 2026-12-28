import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { readOutlineRecord } from "@/lib/course/store";
import { createServerSupabase } from "@/lib/supabase/server";

// Shared workspace context for one analysis: repository identity, analysed
// commit, freshness (a newer complete analysis exists?) and the lesson +
// wiki indexes every section uses to cross-link. Read through the member
// client so RLS decides access.

export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });

  const db = await createServerSupabase();
  const analysis = await db
    .from("analyses")
    .select("id, status, project_id, commit_sha, created_at, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .maybeSingle();
  if (analysis.error) return NextResponse.json({ error: "reading the analysis failed" }, { status: 500 });
  if (!analysis.data || typeof analysis.data.projects?.repo_owner !== "string") {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }

  const [newer, wiki, outline] = await Promise.all([
    db
      .from("analyses")
      .select("id, commit_sha, created_at")
      .eq("project_id", analysis.data.project_id)
      .eq("status", "complete")
      .gt("created_at", analysis.data.created_at)
      .order("created_at", { ascending: false })
      .limit(1),
    db.from("wiki_sections").select("section_path, title").eq("analysis_id", analysisId).order("section_path").limit(80),
    readOutlineRecord(db, analysisId).catch(() => null),
  ]);

  const lessons = outline
    ? outline.outline.modules.flatMap((chapter) =>
        chapter.lessons.map((lesson) => ({
          id: lesson.id,
          title: lesson.title,
          subject: lesson.subject,
          files: lesson.scope.files,
          dirs: lesson.scope.dirs,
          module: chapter.title,
        })),
      )
    : [];

  return NextResponse.json({
    repository: { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name },
    commitSha: analysis.data.commit_sha,
    status: analysis.data.status,
    stale: newer.data?.[0] ?? null,
    lessons,
    wiki: (wiki.data ?? []).map((row) => ({ path: row.section_path, title: row.title })),
  });
}
