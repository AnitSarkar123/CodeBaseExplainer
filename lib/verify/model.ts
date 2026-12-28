import { getAiClient } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import { parseJsonLoose } from "../tutor/validate.ts";
import { VERIFY_SCHEMA, VERIFY_SYSTEM, verifyMessage } from "./prompt.ts";
import type { ExtractedClaim } from "./types.ts";

// The independent model pass. Its verdicts can only downgrade a claim (mark a
// supported claim contradicted) — a "supported" verdict never promotes a claim
// to verified, because the deterministic checks own that status.

export type VerifierResult = { index: number; verdict: "supported" | "contradicted" | "unclear"; reason: string };

export type VerifyContext = { evidenceSummary: string; excerpts: string };

export async function modelVerifyClaims(
  claims: Array<Pick<ExtractedClaim, "text" | "citations">>,
  context: VerifyContext,
): Promise<VerifierResult[]> {
  getAiClient();
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const model = getActiveProvider(config).verifyModel;
  const client = getAiClient();
  const response = await client.complete({
    model,
    messages: [
      { role: "system", content: VERIFY_SYSTEM },
      { role: "user", content: verifyMessage(claims, context) },
    ],
    responseFormat: { type: "json_schema", json_schema: VERIFY_SCHEMA },
    maxTokens: 1500,
  });
  const content = response.choices[0]?.message.content?.trim() ?? "";
  if (content === "") return [];
  const parsed: unknown = parseJsonLoose(content);
  if (typeof parsed !== "object" || parsed === null) return [];
  const results = (parsed as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const out: VerifierResult[] = [];
  for (const item of results) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.index !== "number" || !Number.isInteger(record.index)) continue;
    if (record.verdict !== "supported" && record.verdict !== "contradicted" && record.verdict !== "unclear") continue;
    out.push({ index: record.index, verdict: record.verdict, reason: typeof record.reason === "string" ? record.reason : "" });
  }
  return out;
}
