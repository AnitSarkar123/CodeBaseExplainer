import { Adjacency } from "../graph/reach";
import type { UnifiedSymbol, UnifiedSymbolKind } from "../parser/types";
import type { CandidateFile } from "../parser/walk.ts";

/** Simple scoring model – can be tuned later. */
export interface Signal {
  lexical: number;      // ts_rank score (0‑1)
  exact: number;        // 1 if exact identifier match, else 0
  path: number;         // 1 if path contains query term, else 0
  graph: number;        // 1 / hop distance (closer = higher)
  importance: number;   // derived from fan_in/fan_out & exported
  doc: number;          // 1 if documentation present, else 0
}

/** Result of a search – one row per hit. */
export interface SearchResult {
  path: string;
  start_line: number;
  end_line: number;
  symbol_name: string | null;
  symbol_kind: string | null;
  content_hash: string;
  token_estimate: number;
  score: number;
}

/** Core ranking function – pure, no DB access. */
export function rank(
  hits: ReadonlyArray<{
    path: string;
    start_line: number;
    end_line: number;
    symbol_name: string | null;
    symbol_kind: string | null;
    content_hash: string;
    token_estimate: number;
    /** ts_rank score (0‑1) */
    lexical: number;
    /** true if query term exactly matches symbol_name or name */
    exact: boolean;
    /** true if query term appears in file path */
    pathMatch: boolean;
    /** hop distance from seed node (0 = seed) */
    graphHop: number;
    /** symbol importance: fan_in * fan_out * (exported ? 2 : 1) */
    importance: number;
    /** true if documentation comment exists */
    doc: boolean;
  }>[],
  signals: ReadonlyArray<Signal>,
  graph: Adjacency,
  symbols: ReadonlyArray<{
    qualified_name: string;
    name: string;
    kind: UnifiedSymbolKind;
    exported: boolean;
    /** fan_in / fan_out counts */
    fan_in: number;
    fan_out: number;
  }>
): SearchResult[] {
  return hits
      .map<(hit: {
        path: string;
        start_line: number;
        end_line: number;
        symbol_name: string | null;
        symbol_kind: string | null;
        content_hash: string;
        token_estimate: number;
        lexical: number;
        exact: boolean;
        pathMatch: boolean;
        graphHop: number;
        importance: number;
        doc: boolean;
      }> => {
      // Exact identifier match (name or qualified_name)
      const exact = hit.exact ? 10 : 0;

      // Path match (simple contains)
      const pathScore = hit.pathMatch ? 5 : 0;

      // Graph proximity – we treat the seed as the hit's own file; distance 0 is best.
      // Since adjacency is file‑to‑file, we approximate with graphHop (0 = same file).
      const graphScore = 1 / (hit.graphHop + 1);

      // Symbol importance – combine fan_in, fan_out and exported flag.
      const importance = hit.importance;

      // Documentation presence
      const docScore = hit.doc ? 2 : 0;

      // Lexical rank (0‑1) – treat as linear contribution
      const lexicalScore = hit.lexical;

      const totalScore = lexicalScore + exact + pathScore + graphScore + importance + docScore;

      return {
          path: hit.path,
          start_line: hit.start_line,
          end_line: hit.end_line,
          symbol_name: hit.symbol_name,
          symbol_kind: hit.symbol_kind,
          content_hash: hit.content_hash,
          token_estimate: hit.token_estimate,
        score: totalScore,
        } as SearchResult;
    })
    .sort((a, b) => {
  const scoreDiff = b.score - a.score;
  if (scoreDiff !== 0) return scoreDiff;
  const rangeDiff = (a.end_line - a.start_line) - (b.end_line - b.start_line);
  if (rangeDiff !== 0) return rangeDiff;
  return a.start_line - b.start_line;
});
}