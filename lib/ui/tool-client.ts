"use client";

// Client-side access to the read-only exploration tools. One helper, so both
// the chat and the source explorer speak to the same gated endpoint.

export type ToolEnvelope<T> =
  | { tool: string; ok: true; data: T; truncated: boolean; nextCursor: number | null; notice: string }
  | { tool: string; ok: false; error: { code: string; message: string; field?: string }; notice: string };

export async function callTool<T>(analysisId: string, tool: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ToolEnvelope<T>> {
  const response = await fetch("/api/chat/tool", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ analysisId, tool, args }),
    signal,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    return { tool, ok: false, error: { code: "http", message: String((detail as { error?: string }).error ?? response.statusText) }, notice: "" };
  }
  return (await response.json()) as ToolEnvelope<T>;
}
