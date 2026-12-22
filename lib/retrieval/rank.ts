// Ranking is a pure function over pre-scored hits: it adds the signals up and
// breaks ties deterministically. It never sees the database or the network, so
// a test can call it with literals.

/** One scored hit. The signals are computed by the caller (search.ts); rank
 * only weighs them. */
export interface RetrievalHit {
  path: string;
  start_line: number;
  end_line: number;
  symbol_name: string | null;
  symbol_kind: string | null;
  content_hash: string;
  token_estimate: number;
  /** FTS match strength. PostgREST can't return ts_rank, so search.ts derives
   * this from the match order: 1.0 for the first hit, decaying to 0. */
  lexical: number;
  /** True when the query term equals the symbol's name. */
  exact: boolean;
  /** True when the query term appears in the file path. */
  pathMatch: boolean;
  /** Hop distance from a seed hit over stored edges: 0 for the seeds, 1 for
   * their direct neighbours. */
  graphHop: number;
  /** Bounded symbol importance, 0–4: log-scaled fan-in/fan-out plus a point
   * for being exported. Capped so one hub file can't swallow the ranking. */
  importance: number;
  /** True when the hit was surfaced by a documentation match. */
  doc: boolean;
}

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

// Signal weights. Exact identifier matches dominate; everything else is a
// nudge. Importance and lexical arrive already bounded to comparable ranges.
const EXACT_WEIGHT = 10;
const PATH_WEIGHT = 5;
const DOC_WEIGHT = 2;

export function rank(hits: ReadonlyArray<RetrievalHit>): SearchResult[] {
  return hits
    .map((hit): SearchResult => {
      const exact = hit.exact ? EXACT_WEIGHT : 0;
      const path = hit.pathMatch ? PATH_WEIGHT : 0;
      // 0 hops (the hit itself) scores 1; each hop out halves the credit.
      const graph = 1 / (hit.graphHop + 1);
      const doc = hit.doc ? DOC_WEIGHT : 0;
      return {
        path: hit.path,
        start_line: hit.start_line,
        end_line: hit.end_line,
        symbol_name: hit.symbol_name,
        symbol_kind: hit.symbol_kind,
        content_hash: hit.content_hash,
        token_estimate: hit.token_estimate,        score: hit.lexical + exact + path + graph + hit.importance + doc,
      };
    })
    // The spec's tie-break: path, then start_line. Two rows can't share both
    // (the unique index forbids it), so the order is total and deterministic.
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.path.localeCompare(b.path) ||
        a.start_line - b.start_line,
    );
}
