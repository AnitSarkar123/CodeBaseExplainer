import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { getSession, loadHistory } from "@/lib/agent/chat/store";

// GET /api/chat/sessions/[sessionId] — the session with its messages, as far
// as this member's organization can see them.

export async function GET(_request: Request, { params }: { params: Promise<{ sessionId: string }> }): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { sessionId } = await params;
  const db = await createServerSupabase();
  const session = await getSession(db, sessionId);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });
  const messages = await loadHistory(db, sessionId);
  return NextResponse.json({
    session,
    messages: messages.filter((message) => message.role !== "tool"),
  });
}
