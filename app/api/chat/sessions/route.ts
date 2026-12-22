import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { createSession, listSessions } from "@/lib/agent/chat/store";

// GET /api/chat/sessions?analysisId=… — the signed-in member's sessions for one
// analysis. RLS decides what comes back; the query carries no org filter.

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const db = await createServerSupabase();
  return NextResponse.json({ sessions: await listSessions(db, analysisId) });
}

// POST /api/chat/sessions — { analysisId, title? } starts a new conversation.
export async function POST(request: Request): Promise<Response> {
  const { userId, orgId } = await auth();
  if (!userId || !orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { analysisId?: unknown; title?: unknown };
  try {
    body = (await request.json()) as { analysisId?: unknown; title?: unknown };
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  if (typeof body.analysisId !== "string") {
    return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  }
  const db = await createServerSupabase();
  const session = await createSession(db, body.analysisId, orgId, typeof body.title === "string" ? body.title.slice(0, 80) : undefined);
  return NextResponse.json({ session });
}
