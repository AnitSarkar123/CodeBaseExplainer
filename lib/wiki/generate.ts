import { getAiClient } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import { WIKI_CORRECTION_SUFFIX, WIKI_OUTLINE_SCHEMA, WIKI_OUTLINE_SYSTEM, WIKI_SECTION_SYSTEM, wikiSectionMessage, type SectionBundle } from "../ai/prompts.ts";
import type { AiClient } from "../ai/client.ts";
import { validateWikiCitations } from "./wiki.ts";

// One wikiModel call per section. The bundle is the whole prompt's evidence:
// what the model can cite is exactly what the bundle carries, and the citation
// check below enforces that on the way out.

export type GeneratedSection = {
  body: string;
  model: string;
  citations: { path?: string; symbol?: string }[];
  dropped: number;
  tokens: { prompt: number; completion: number };
};

const MAX_SECTION_TOKENS = 8_000;

// Step one: the page's own headings and what goes under each. It is the same
// bundle, a far smaller answer, and a page that is planned before it is
// written keeps the sectioned shape instead of drifting into one long text.
async function outlineSection(client: AiClient, model: string, bundle: SectionBundle): Promise<string> {
  try {
    const response = await client.complete({
      model,
      messages: [
        { role: "system", content: WIKI_OUTLINE_SYSTEM },
        { role: "user", content: wikiSectionMessage(bundle) },
      ],
      responseFormat: { type: "json_schema", json_schema: WIKI_OUTLINE_SCHEMA },
      maxTokens: 1_200,
    });
    const raw = response.choices[0]?.message.content?.trim() ?? "";
    if (raw === "") return "";
    const parsed = JSON.parse(raw) as { headings?: Array<{ heading?: unknown; topic?: unknown }> };
    const headings = (parsed.headings ?? [])
      .filter((entry) => typeof entry.heading === "string" && typeof entry.topic === "string")
      .slice(0, 5);
    if (headings.length === 0) return "";
    return `\n\nPage outline (exactly these "##" headings, in this order; the topic says what belongs under it):\n${headings
      .map((entry, index) => `${index + 1}. ${String(entry.heading)} — ${String(entry.topic)}`)
      .join("\n")}`;
  } catch {
    // An outline that fails to parse falls back to the unplanned page.
    return "";
  }
}

export async function generateSection(bundle: SectionBundle, findings?: Array<{ claim: string; reason: string }>): Promise<GeneratedSection> {
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const model = getActiveProvider(config).wikiModel;
  const client = getAiClient(config);

  // Only the first draft is planned; a correction pass keeps the same outline.
  const outline = findings !== undefined && findings.length > 0 ? "" : await outlineSection(client, model, bundle);
  const correcting = findings !== undefined && findings.length > 0;
  const user = (correcting
    ? `${wikiSectionMessage(bundle)}\n\n${WIKI_CORRECTION_SUFFIX}${findings.map((f) => `- "${f.claim}" — ${f.reason}`).join("\n")}`
    : wikiSectionMessage(bundle)) + outline;

  const response = await client.complete({
    model,
    messages: [
      { role: "system", content: WIKI_SECTION_SYSTEM },
      { role: "user", content: user },
    ],
    maxTokens: MAX_SECTION_TOKENS,
  });
  const body = response.choices[0]?.message.content?.trim() ?? "";
  if (body === "") throw new Error(`${model} returned an empty section`);

  return {
    body,
    model,
    ...validateAgainstBundle(body, bundle),
    tokens: {
      prompt: response.usage?.promptTokens ?? 0,
      completion: response.usage?.completionTokens ?? 0,
    },
  };
}

/**
 * Every [[file:path]] / [[symbol:name]] marker must resolve inside the
 * section's own bundle: its files and symbols, the files its summaries name,
 * and the paths the insights list. Anything else is counted, not kept.
 */
function validateAgainstBundle(body: string, bundle: SectionBundle): { citations: { path?: string; symbol?: string }[]; dropped: number } {
  const paths = new Set<string>();
  for (const file of bundle.files) paths.add(file.path);
  for (const summary of bundle.summaries) for (const path of summary.files) paths.add(path);
  for (const path of bundle.insights.unimported) paths.add(path);
  for (const entry of bundle.insights.heavilyImported) paths.add(entry.path);
  for (const entry of bundle.insights.longFiles) paths.add(entry.path);
  for (const route of bundle.routes) paths.add(route.file);

  const symbols = new Set<string>();
  for (const file of bundle.files) for (const sym of file.symbols) symbols.add(sym.name);

  return validateWikiCitations(body, {
    files: [...paths].map((path) => ({ path })),
    symbols: [...symbols].map((name) => ({ name })),
    // The validator reads only these two lists.
  } as Parameters<typeof validateWikiCitations>[1]);
}
