import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { ToolContext } from "@/lib/agent/context";
import { callTool, TOOLS } from "@/lib/agent/registry";

// POST /api/chat/tool — one read-only exploration call for the UI. The body is
// { analysisId, tool, args }. The registry is entirely read-only; the run is
// bound to one analysis and RLS decides what the member may read.

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { analysisId?: unknown; tool?: unknown; args?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  if (typeof body.analysisId !== "string" || typeof body.tool !== "string") {
    return NextResponse.json({ error: "analysisId and tool are required" }, { status: 400 });
  }
  if (!TOOLS.some((tool) => tool.name === body.tool)) {
    return NextResponse.json({ error: `no tool named ${body.tool}` }, { status: 404 });
  }
  const db = await createServerSupabase();
  const ctx = new ToolContext(db, body.analysisId);
  const result = await callTool(body.tool, ctx, body.args ?? {}, request.signal);
  return NextResponse.json(result);
}
