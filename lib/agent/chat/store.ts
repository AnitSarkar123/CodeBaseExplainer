import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "../../supabase/database.types.ts";

type Db = SupabaseClient<Database>;

// Conversation persistence. Every read and write goes through the member-scoped
// client the caller passes in: a session another organization owns does not
// come back, which is the policy working, not a where clause.

export type SessionRow = Database["public"]["Tables"]["chat_sessions"]["Row"];
export type MessageRow = Database["public"]["Tables"]["chat_messages"]["Row"];

export type NewMessage = {
  role: "user" | "assistant" | "tool";
  content: string;
  toolName?: string;
  toolResult?: Json;
  citations?: Json;
  summary?: boolean;
};

export async function listSessions(db: Db, analysisId: string): Promise<SessionRow[]> {
  const { data, error } = await db
    .from("chat_sessions")
    .select("*")
    .eq("analysis_id", analysisId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(`listing chat sessions failed: ${error.message}`);
  return data ?? [];
}

export async function createSession(db: Db, analysisId: string, organizationId: string, title?: string): Promise<SessionRow> {
  const { data, error } = await db
    .from("chat_sessions")
    .insert({ organization_id: organizationId, analysis_id: analysisId, title: title ?? "New chat" })
    .select()
    .single();
  if (error) throw new Error(`creating the chat session failed: ${error.message}`);
  return data;
}

// Returns null when the session does not exist or belongs to another
// organization — the caller cannot tell the difference, and should not.
export async function getSession(db: Db, sessionId: string): Promise<SessionRow | null> {
  const { data, error } = await db.from("chat_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (error) throw new Error(`reading the chat session failed: ${error.message}`);
  return data;
}

export async function loadHistory(db: Db, sessionId: string): Promise<MessageRow[]> {
  const { data, error } = await db
    .from("chat_messages")
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) throw new Error(`reading the chat history failed: ${error.message}`);
  return data ?? [];
}

export async function appendMessages(db: Db, organizationId: string, sessionId: string, messages: NewMessage[]): Promise<void> {
  if (messages.length === 0) return;
  const { error } = await db.from("chat_messages").insert(
    messages.map((message) => ({
      organization_id: organizationId,
      session_id: sessionId,
      role: message.role,
      content: message.content,
      tool_name: message.toolName ?? null,
      tool_result: message.toolResult ?? null,
      citations: message.citations ?? null,
      summary: message.summary ?? false,
    })),
  );
  if (error) throw new Error(`saving the chat messages failed: ${error.message}`);
}

// The session title comes from the user's first message — repository content,
// so it is truncated hard and never treated as anything but a label.
export async function renameSessionFromMessage(db: Db, sessionId: string, message: string): Promise<void> {
  const title = message.slice(0, 80).replace(/\s+/g, " ").trim() || "New chat";
  const { error } = await db.from("chat_sessions").update({ title }).eq("id", sessionId);
  if (error) throw new Error(`renaming the chat session failed: ${error.message}`);
}

// Regenerate: drop the last user/assistant exchange so the turn can run again.
// Returns the user text that was removed, or null when nothing is removable.
export async function dropLastExchange(db: Db, sessionId: string): Promise<string | null> {
  const rows = await loadHistory(db, sessionId);
  const lastAssistant = [...rows].reverse().find((row) => row.role === "assistant");
  const lastUser = [...rows].reverse().find((row) => row.role === "user");
  if (!lastAssistant || !lastUser) return null;
  const { error } = await db
    .from("chat_messages")
    .delete()
    .in("id", [lastAssistant.id, lastUser.id]);
  if (error) throw new Error("dropping the last exchange failed: " + error.message);
  return lastUser.content;
}
