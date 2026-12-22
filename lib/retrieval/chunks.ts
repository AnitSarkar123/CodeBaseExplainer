import { createHash } from "node:crypto";

import { getLanguageAdapter } from "../parser/registry.ts";
import type { UnifiedSymbol, UnifiedSymbolKind } from "../parser/types.ts";
import type { CandidateFile } from "../parser/walk.ts";

export type ChunkKind = "module" | "symbol";

/** Exactly the payload `replace_retrieval_chunks` reads. `body` is consumed by
 * the RPC's `to_tsvector` and never stored. */
export type Chunk = {
  path: string;
  language: string;
  chunk_kind: ChunkKind;
  symbol_name: string | null;
  symbol_kind: string | null;
  start_line: number;
  end_line: number;
  content_hash: string;
  token_estimate: number;
  body: string;
};

// Enums, variables and parameters stay inside the module chunk: a symbol chunk
// exists to give a precise range for a name that can be searched for.
const SYMBOL_CHUNK_KINDS: ReadonlySet<UnifiedSymbolKind> = new Set<UnifiedSymbolKind>([
  "function",
  "async-function",
  "method",
  "class",
  "interface",
  "trait",
]);

type Range = { start: number; end: number; symbol_name: string; symbol_kind: string };

/** One entry per physical line, counted the way `countLines` in `walk.ts` does. */
function splitLines(content: string): string[] {
  const all = content.split("\n");
  if (all[all.length - 1] === "") all.pop();
  return all;
}

function rangesOf(symbols: readonly UnifiedSymbol[], total: number): Range[] {
  const entries = symbols
    .filter((symbol) => symbol.location.line >= 1 && symbol.location.line <= total)
    .map((symbol) => ({
      start: symbol.location.line,
      end: symbol.location.endLine,
      symbol_name: symbol.name,
      symbol_kind: symbol.kind,
    }))
    .sort((a, b) => a.start - b.start || (a.end ?? total) - (b.end ?? total));

  const resolved: Range[] = entries.map((entry, index) => {
    const next = entries[index + 1];
    const end = entry.end ?? (next ? Math.max(entry.start, next.start - 1) : total);
    return { ...entry, end: Math.min(Math.max(end, entry.start), total) };
  });

  // Overlapping ranges collapse: the unique index keys on start_line, so two
  // rows starting on the same line would collide.
  const merged: Range[] = [];
  for (const range of resolved) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function chunk(
  path: string,
  language: string,
  kind: ChunkKind,
  name: string | null,
  symbolKind: string | null,
  start: number,
  end: number,
  text: readonly string[],
): Chunk {
  const body = text.slice(start - 1, end).join("\n");
  return {
    path,
    language,
    chunk_kind: kind,
    symbol_name: name,
    symbol_kind: symbolKind,
    start_line: start,
    end_line: end,
    content_hash: createHash("sha256").update(body).digest("hex"),
    // Approximate and labelled as such: exact tokenisation needs the provider.
    token_estimate: Math.ceil(body.length / 4),
    body,
  };
}

export function buildChunks(
  files: readonly CandidateFile[],
  symbols: readonly UnifiedSymbol[],
  contents: ReadonlyMap<string, string>,
): Chunk[] {
  const byFile = new Map<string, UnifiedSymbol[]>();
  for (const symbol of symbols) {
    if (!SYMBOL_CHUNK_KINDS.has(symbol.kind)) continue;
    const list = byFile.get(symbol.filePath);
    if (list) list.push(symbol);
    else byFile.set(symbol.filePath, [symbol]);
  }

  const chunks: Chunk[] = [];
  for (const file of files) {
    const content = contents.get(file.path);
    if (content === undefined) continue;
    const text = splitLines(content);
    const total = text.length;
    if (total === 0) continue;

    const language = getLanguageAdapter(file.path)?.id ?? "unknown";
    for (const range of rangesOf(byFile.get(file.path) ?? [], total)) {
      chunks.push(
        chunk(file.path, language, "symbol", range.symbol_name, range.symbol_kind, range.start, range.end, text),
      );
    }
    // A whole-file chunk keeps every line searchable even when the adapters
    // found no symbols. Its tsvector repeats the symbol bodies; that is the
    // price of never leaving a line unindexed.
    chunks.push(chunk(file.path, language, "module", null, null, 1, total, text));
  }
  return chunks;
}
