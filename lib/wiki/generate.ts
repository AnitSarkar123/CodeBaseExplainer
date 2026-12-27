import { getAiClient } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import { WIKI_CORRECTION_SUFFIX, WIKI_SECTION_SYSTEM, wikiSectionMessage, type SectionBundle } from "../ai/prompts.ts";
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

export async function generateSection(bundle: SectionBundle, findings?: Array<{ claim: string; reason: string }>): Promise<GeneratedSection> {
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const model = getActiveProvider(config).wikiModel;
  const client = getAiClient(config);

  const correcting = findings !== undefined && findings.length > 0;
  const user = correcting
    ? `${wikiSectionMessage(bundle)}\n\n${WIKI_CORRECTION_SUFFIX}${findings.map((f) => `- "${f.claim}" — ${f.reason}`).join("\n")}`
    : wikiSectionMessage(bundle);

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
