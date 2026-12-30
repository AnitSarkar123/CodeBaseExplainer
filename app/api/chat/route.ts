import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { withUserDatabase } from "@/lib/db/byo";
import { createAdminSupabase } from "@/lib/supabase/admin";

import { enqueueJob } from "@/lib/supabase/queue";
import { createServerSupabase } from "@/lib/supabase/server";
import { runAgent, MAX_STEPS } from "@/lib/agent/chat/agent";
import { withUserAi } from "@/lib/ai/byok";
import { appendMessages, getSession, renameSessionFromMessage } from "@/lib/agent/chat/store";
import type { Citation } from "@/lib/agent/chat/types";

// POST /api/chat — one conversational turn, streamed as server-sent events.
// Body: { sessionId, message }. The session binds the analysis; the agent is
// bound to that analysis for the whole run and can never be pointed elsewhere.

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const scoped = await auth();
  if (!scoped.userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return withUserDatabase(createAdminSupabase(), scoped.userId, () => handlePost(request));
}

async function handlePost(request: Request): Promise<Response> {
  const { userId, orgId } = await auth();
  if (!userId || !orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  const parsed = body as { sessionId?: unknown; message?: unknown };
  if (typeof parsed.sessionId !== "string" || typeof parsed.message !== "string" || parsed.message.trim() === "") {
    return NextResponse.json({ error: "sessionId and message are required" }, { status: 400 });
  }
  const userMessage: string = parsed.message;
  if (userMessage.length > 8_000) {
    return NextResponse.json({ error: "message too long" }, { status: 400 });
  }

  const db = await createServerSupabase();
  // RLS decides whether this session exists for this member.
  const session = await getSession(db, parsed.sessionId);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });

  await appendMessages(db, session.organization_id, session.id, [{ role: "user", content: parsed.message }]);
  if (session.title === "New chat") await renameSessionFromMessage(db, session.id, parsed.message);

  const encoder = new TextEncoder();
  const requestSignal = request.signal;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let answer = "";
      let citations: Citation[] = [];
      const toolsUsed: string[] = [];
      try {
        await withUserAi(createAdminSupabase(), userId, async () => {
        for await (const event of runAgent({
          db,
          analysisId: session.analysis_id,
          userMessage,
          signal: requestSignal,
        })) {
          if (event.type === "answer") {
            answer += event.text;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } else if (event.type === "citations") {
            citations = event.citations;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } else if (event.type === "tool_result" && !event.cached) {
            toolsUsed.push(event.tool);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } else if (event.type !== "status") {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          }
        }
        });
        // The agent run can outlive the 60-second Clerk token that started the
        // request, so the final write uses the server client (membership was
        // already proven by the RLS session read above).
        const admin = createAdminSupabase();
        await appendMessages(admin, session.organization_id, session.id, [
          { role: "assistant", content: answer, citations, toolName: toolsUsed.length > 0 ? toolsUsed.join(",") : undefined, toolResult: { steps: MAX_STEPS, toolsUsed } },
        ]);
        // Queue an independent verification of the stored answer.
        try {
          const saved = await admin
            .from("chat_messages")
            .select("id")
            .eq("session_id", session.id)
            .eq("role", "assistant")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (saved.data?.id) {
            await enqueueJob(
              admin,
              session.organization_id,
              "verify_citations",
              `verify:chat:${session.id}:${saved.data.id}`,
              { analysisId: session.analysis_id, kind: "chat", ref: saved.data.id, mode: "deep" },
              { analysisId: session.analysis_id, maxAttempts: 1 },
            );
          }
        } catch {
          // Chat answers verify asynchronously; an enqueue failure is not fatal.
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      } catch (error) {
        const message = error instanceof Error ? error.message : "the chat request failed";
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message })}\n\n`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
