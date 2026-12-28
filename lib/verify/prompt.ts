import type { ExtractedClaim } from "./types.ts";

// The independent verifier prompt. It is deliberately separate from every
// generation prompt and never receives the generator's reasoning — only the
// claims and the repository evidence.

export const VERIFY_SYSTEM = `You are an independent fact-checker for claims about a software repository.

You are given claims (each with its cited files/symbols/line ranges), a summary of the stored parse evidence, and fresh excerpts of cited files. Judge whether the evidence supports each claim.

Rules:
- A claim is "supported" only if the given evidence directly shows it.
- "contradicted" if the evidence shows the opposite or the cited file does not contain what the claim says.
- "unclear" when the evidence is insufficient.
- Be strict: plausible is not supported. Never invent files or symbols.
- You are NOT the author. Agreement is not proof; base every verdict on the evidence text provided.
- Output JSON only, no markdown fences: { "results": [{ "index": number, "verdict": "supported" | "contradicted" | "unclear", "reason": string }] }
- Give one result per claim index you were asked about.`;

export function verifyMessage(
  claims: Array<Pick<ExtractedClaim, "text" | "citations">>,
  context: { evidenceSummary: string; excerpts: string },
): string {
  return [
    "Claims to check (index refers to this array):",
    JSON.stringify(claims.map((claim, index) => ({ index, claim: claim.text, citations: claim.citations })), null, 1),
    "",
    "Stored evidence summary:",
    context.evidenceSummary,
    "",
    context.excerpts.trim() !== "" ? "Fresh excerpts of cited files:" : "No fresh excerpts were available.",
    context.excerpts,
    "",
    "Return the JSON verdicts now.",
  ].join("\n");
}

export const VERIFY_SCHEMA = {
  name: "claim_verifications",
  strict: true,
  schema: {
    type: "object",
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            verdict: { type: "string", enum: ["supported", "contradicted", "unclear"] },
            reason: { type: "string" },
          },
          required: ["index", "verdict", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["results"],
    additionalProperties: false,
  },
};
