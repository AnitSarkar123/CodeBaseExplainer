import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { buildWikiInput } from "@/lib/wiki/build";
import { generateWiki, readWiki, storeWiki } from "@/lib/wiki/wiki";

// GET returns the stored wiki (or null); POST generates and replaces it.
// Generation reads the structure through the member client, so a member whose
// policy cannot read the analysis cannot generate a wiki for it either.

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const analysisId = new URL(request.url).searchParams.get("analysisId");
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  const db = await createServerSupabase();
  return NextResponse.json({ wiki: await readWiki(db, analysisId) });
}

export async function POST(request: Request): Promise<Response> {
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
  const db = await createServerSupabase();
  const input = await buildWikiInput(db, body.analysisId);
  const wiki = await generateWiki(input);
  await storeWiki(db, { id: body.analysisId, organizationId: input.organizationId }, wiki);
  return NextResponse.json({ ok: true, dropped: wiki.dropped });
}
