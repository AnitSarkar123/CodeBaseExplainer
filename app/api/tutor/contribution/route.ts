import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { collectContributionData } from "@/lib/tutor/contribution";

// Contribution learning mode data: real repository documents, scripts, test
// layout, import hotspots and real GitHub issues (empty + noted when GitHub
// cannot be reached, never invented).

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const db = await createServerSupabase();
  const analysis = await db
    .from("analyses")
    .select("id, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .maybeSingle();
  if (analysis.error) return NextResponse.json({ error: "reading the analysis failed" }, { status: 500 });
  if (!analysis.data || typeof analysis.data.projects?.repo_owner !== "string") {
    return NextResponse.json({ error: "analysis not found" }, { status: 404 });
  }
  try {
    const data = await collectContributionData(db, analysisId);
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "collecting contribution data failed" },
      { status: 502 },
    );
  }
}
