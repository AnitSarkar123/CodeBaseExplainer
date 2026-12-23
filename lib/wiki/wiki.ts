import { getAiClient } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import { WIKI_SYSTEM, WIKI_USER_TEMPLATE, type WikiInput } from "../ai/prompts.ts";
import type { Db } from "../agent/context.ts";

// One model call on the stored structure, one stored document. Citations in
// the body use the prompt's [[file:path]] / [[symbol:name]] markers; every
// marker is checked against the stored files and symbols before it counts.

export type GeneratedWiki = {
  body: string;
  model: string;
  citations: { path?: string; symbol?: string }[];
  dropped: number;
};

export async function generateWiki(input: WikiInput): Promise<GeneratedWiki> {
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const model = getActiveProvider(config).wikiModel;
  const client = getAiClient(config);
  const response = await client.complete({
    model,
    messages: [
      { role: "system", content: WIKI_SYSTEM },
      { role: "user", content: fill(WIKI_USER_TEMPLATE, input) },
    ],
    maxTokens: 8_000,
  });
  const body = response.choices[0]?.message.content ?? "";
  if (body.trim() === "") throw new Error("the model returned an empty wiki");
  return { body, model, ...validateWikiCitations(body, input) };
}

function fill(template: string, input: WikiInput): string {
  const list = (items: readonly unknown[], label: string): string =>
    `${label} (${items.length}):\n${items.slice(0, 400).map((item) => JSON.stringify(item)).join("\n")}`;
  return template
    .replaceAll("{owner}", input.repository.owner)
    .replaceAll("{name}", input.repository.name)
    .replaceAll("{commitSha}", input.commitSha)
    .replaceAll("{fileList}\n\nFiles ({fileCount}):", list(input.files, "Files"))
    .replaceAll("{routeList}\n\nRoutes ({routeCount}):", list(input.routes, "Routes"))
    .replaceAll("{symbolList}\n\nSymbols ({symbolCount}):", list(input.symbols, "Symbols"))
    .replaceAll("{callGraphList}\n\nCall Graph Edges ({callGraphCount}):", list(input.callGraph, "Call Graph Edges"))
    .replaceAll("{fileCount}", String(input.files.length))
    .replaceAll("{routeCount}", String(input.routes.length))
    .replaceAll("{symbolCount}", String(input.symbols.length))
    .replaceAll("{callGraphCount}", String(input.callGraph.length))
    .replaceAll("{cycleCount}", String(input.insights.cycles.length))
    .replaceAll("{unimportedCount}", String(input.insights.unimported.length))
    .replaceAll("{heavilyImportedCount}", String(input.insights.heavilyImported.length))
    .replaceAll("{longFileCount}", String(input.insights.longFiles.length));
}

const MARKER = /\[\[(file|symbol):([^\]]+)\]\]/g;

export function validateWikiCitations(body: string, input: WikiInput): { citations: { path?: string; symbol?: string }[]; dropped: number } {
  const paths = new Set(input.files.map((file) => file.path));
  const symbols = new Set(input.symbols.map((symbol) => symbol.name));
  const citations: { path?: string; symbol?: string }[] = [];
  let dropped = 0;
  for (const match of body.matchAll(MARKER)) {
    if (match[1] === "file" && paths.has(match[2])) {
      if (!citations.some((citation) => citation.path === match[2])) citations.push({ path: match[2] });
    } else if (match[1] === "symbol" && symbols.has(match[2])) {
      if (!citations.some((citation) => citation.symbol === match[2])) citations.push({ symbol: match[2] });
    } else {
      dropped++;
    }
  }
  return { citations, dropped };
}

export async function readWiki(db: Db, analysisId: string) {
  const { data, error } = await db.from("wiki_documents").select("*").eq("analysis_id", analysisId).maybeSingle();
  if (error) throw new Error(`reading the wiki failed: ${error.message}`);
  return data;
}

export async function storeWiki(
  db: Db,
  target: { id: string; organizationId: string },
  wiki: GeneratedWiki,
): Promise<void> {
  // Replace semantics: delete the analysis' row, insert the new one.
  const deleted = await db.from("wiki_documents").delete().eq("analysis_id", target.id);
  if (deleted.error) throw new Error(`replacing the wiki failed: ${deleted.error.message}`);
  const { error } = await db.from("wiki_documents").insert({
    organization_id: target.organizationId,
    analysis_id: target.id,
    body: wiki.body,
    model: wiki.model,
    citations: wiki.citations,
    dropped_citations: wiki.dropped,
  });
  if (error) throw new Error(`storing the wiki failed: ${error.message}`);
}
