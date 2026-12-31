import { auth } from "@clerk/nextjs/server";
import type { Json } from "@/lib/supabase/database.types";
import { NextResponse } from "next/server";
import { withUserDatabase } from "@/lib/db/byo";
import { createAdminSupabase } from "@/lib/supabase/admin";

import { readOutlineRecord } from "@/lib/course/store";
import { createServerSupabase } from "@/lib/supabase/server";
import { withUserAi } from "@/lib/ai/byok";
import { runTutorAgent } from "@/lib/tutor/agent";
import { buildLearningPath, recommendPrerequisites } from "@/lib/tutor/path";
import { rowToProgress } from "@/lib/tutor/progress";
import { TUTOR_LEVELS, TUTOR_STYLES, TUTOR_TASKS, type TutorContext, type TutorRequest } from "@/lib/tutor/schema";

// The tutor API. "explain", "compare" and the exercise tasks are answered by
// the repository agent (tools → evidence → JSON); "path" and "prerequisites"
// are computed deterministically from the outline and the learner's progress.

export const maxDuration = 60;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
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
  const task = body.task;
  const level = body.level;
  if (!isText(analysisId)) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const allowedTasks = [...TUTOR_TASKS, "path", "prerequisites"];
  if (typeof task !== "string" || !allowedTasks.includes(task)) {
    return NextResponse.json({ error: `task must be one of ${allowedTasks.join(", ")}` }, { status: 400 });
  }
  if (typeof level !== "string" || !(TUTOR_LEVELS as readonly string[]).includes(level)) {
    return NextResponse.json({ error: "level must be beginner, intermediate or advanced" }, { status: 400 });
  }
  const style = typeof body.style === "string" && (TUTOR_STYLES as readonly string[]).includes(body.style) ? (body.style as TutorRequest["style"]) : undefined;

  const db = await createServerSupabase();
  const analysis = await db
    .from("analyses")
    .select("id, commit_sha, organization_id, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .maybeSingle();
  if (analysis.error) return NextResponse.json({ error: "reading the analysis failed" }, { status: 500 });
  if (!analysis.data || typeof analysis.data.projects?.repo_owner !== "string") {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }

  const progressRow = await db
    .from("tutor_progress")
    .select("level, completed_lessons, bookmarks, quiz_results, weak_concepts, updated_at")
    .eq("analysis_id", analysisId)
    .eq("user_id", userId)
    .maybeSingle();
  const progress = rowToProgress(progressRow.data ?? null);

  const outline = await readOutlineRecord(db, analysisId).catch(() => null);

  let context: TutorContext | undefined;
  if (typeof body.context === "object" && body.context !== null && !Array.isArray(body.context)) {
    const raw = body.context as Record<string, unknown>;
    const node = typeof raw.node === "object" && raw.node !== null && !Array.isArray(raw.node) ? (raw.node as Record<string, unknown>) : null;
    const edge = typeof raw.edge === "object" && raw.edge !== null && !Array.isArray(raw.edge) ? (raw.edge as Record<string, unknown>) : null;
    context = {
      lessonId: typeof raw.lessonId === "string" ? raw.lessonId : undefined,
      lessonTitle: typeof raw.lessonTitle === "string" ? raw.lessonTitle : undefined,
      subject: typeof raw.subject === "string" ? raw.subject : undefined,
      stepTitle: typeof raw.stepTitle === "string" ? raw.stepTitle : undefined,
      node:
        node && typeof node.id === "string" && typeof node.label === "string"
          ? {
              id: node.id,
              label: node.label,
              component: typeof node.component === "string" ? node.component : "unknown",
              paths: Array.isArray(node.paths) ? node.paths.filter((item): item is string => typeof item === "string") : [],
            }
          : undefined,
      edge:
        edge && typeof edge.id === "string"
          ? { id: edge.id, label: typeof edge.label === "string" ? edge.label : undefined }
          : undefined,
    };
  }

  const lessonId = typeof body.lessonId === "string" ? body.lessonId : context?.lessonId ?? null;
  const organizationId = typeof analysis.data.organization_id === "string" ? analysis.data.organization_id : null;

  // Each answer is remembered on the learner's progress row: a session timeout
  // or a fresh sign-in must still show what the tutor produced.
  const respond = async <T,>(result: T): Promise<Response> => {
    if (organizationId) {
      await db.from("tutor_progress").upsert(
        {
          organization_id: organizationId,
          user_id: userId,
          analysis_id: analysisId,
          last_result: result as Json,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "analysis_id,user_id" },
      );
    }
    return respond(result);
  };

  if (task === "path" || task === "prerequisites") {
    if (!outline) {
      const result =
        task === "path"
          ? { kind: "path" as const, steps: [], weakConcepts: progress.weakConcepts }
          : { kind: "prerequisites" as const, missing: progress.weakConcepts.map((concept) => ({ concept, reason: "Seen in recent quiz results." })), sources: [] };
      return respond(result);
    }
    const result = task === "path" ? buildLearningPath(outline.outline, progress) : recommendPrerequisites(outline.outline, progress, lessonId);
    return respond(result);
  }

  const tutorRequest: TutorRequest = {
    analysisId,
    task: task as TutorRequest["task"],
    level: level as TutorRequest["level"],
    style,
    conceptA: typeof body.conceptA === "string" ? body.conceptA : undefined,
    conceptB: typeof body.conceptB === "string" ? body.conceptB : undefined,
    context,
    lessonId: lessonId ?? undefined,
  };

  const repository = { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name };
  const commitSha = analysis.data.commit_sha ?? "";
  try {
    const result = await withUserAi(createAdminSupabase(), userId, () => runTutorAgent(db, tutorRequest, {
      repository,
      commitSha,
      level,
      weakConcepts: progress.weakConcepts,
      lessonOutline: outline
        ? outline.outline.modules.flatMap((chapter) => chapter.lessons.map((lesson) => ({ id: lesson.id, title: lesson.title, subject: lesson.subject })))
        : undefined,
    }));
    return respond(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "the tutor could not answer" }, { status: 502 });
  }
}
