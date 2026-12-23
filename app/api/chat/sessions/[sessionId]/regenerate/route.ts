import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { dropLastExchange, getSession } from "@/lib/agent/chat/store";

// One-turn regenerate: drop the last exchange, return the user text.

export async function POST(_request: Request, { params }: { params: Promise<{ sessionId: string }> }): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { sessionId } = await params;
  const db = await createServerSupabase();
  const session = await getSession(db, sessionId);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });
  const message = await dropLastExchange(db, sessionId);
  if (message === null) return NextResponse.json({ error: "nothing to regenerate" }, { status: 400 });
  return NextResponse.json({ message });
}
