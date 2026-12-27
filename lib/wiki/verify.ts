import { getAiClient } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import type { JsonSchema } from "../ai/client.ts";
import { WIKI_SECTION_VERIFY_SYSTEM, wikiSectionVerifyMessage, type SectionBundle } from "../ai/prompts.ts";

// The verifyModel pass. It sees the section and the same bundle the writer
// saw, and judges only [source] claims; [inferred] and [hypothetical] stand as
// labelled. What fails is reported, never silently kept.

export type FailedClaim = { claim: string; reason: string };

const VERDICT_SCHEMA: JsonSchema = {
  name: "wiki_claim_verdicts",
  strict: true,
  schema: {
    type: "object",
    properties: {
      failed: {
        type: "array",
        items: {
          type: "object",
          properties: { claim: { type: "string" }, reason: { type: "string" } },
          required: ["claim", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["failed"],
    additionalProperties: false,
  },
};

/**
 * Verify a section. With claimLimit set (spot verification) only the first
 * claimLimit [source] claims are checked; null checks them all.
 */
export type VerificationResult = { failed: FailedClaim[]; tokens: { prompt: number; completion: number } };

export async function verifySection(
  bundle: SectionBundle,
  body: string,
  claimLimit: number | null,
): Promise<VerificationResult> {
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const model = getActiveProvider(config).verifyModel;
  const client = getAiClient(config);

  const response = await client.complete({
    model,
    messages: [
      { role: "system", content: WIKI_SECTION_VERIFY_SYSTEM },
      { role: "user", content: wikiSectionVerifyMessage(bundle, body, claimLimit) },
    ],
    responseFormat: { type: "json_schema", json_schema: VERDICT_SCHEMA },
  });

  // Model output crosses a trust boundary: parsed and checked, not trusted.
  const content = response.choices[0]?.message.content ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`the verifier did not answer with JSON: ${content.slice(0, 200)}`);
  }
  if (typeof parsed !== "object" || parsed === null) throw new Error("the verifier's answer was not an object");
  const failed = Reflect.get(parsed, "failed");
  if (!Array.isArray(failed)) throw new Error("the verifier's answer had no failed list");
  return {
    failed: failed
      .filter((entry): entry is FailedClaim => {
        if (typeof entry !== "object" || entry === null) return false;
        return typeof Reflect.get(entry, "claim") === "string" && typeof Reflect.get(entry, "reason") === "string";
      })
      .map((entry) => ({ claim: Reflect.get(entry, "claim") as string, reason: Reflect.get(entry, "reason") as string })),
    tokens: {
      prompt: response.usage?.promptTokens ?? 0,
      completion: response.usage?.completionTokens ?? 0,
    },
  };
}
