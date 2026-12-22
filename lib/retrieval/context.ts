import type { SearchResult } from "./rank";

/** One bundle entry: a (possibly merged) line range with the hit it came from. */
export interface ContextHit {
  path: string;
  start_line: number;
  end_line: number;
  token_estimate: number;
  /** The first hit that produced this range. */
  hit: SearchResult;
}

export type ContextSelection = {
  selected: ContextHit[];
  dropped: number;
};

// Two ranges in the same file at most this many lines apart become one, so a
// symbol and the module chunk around it don't spend budget twice.
const MERGE_GAP_LINES = 5;

// Internally each hit carries its position in rank order, so a merge across
// file groups can't scramble the bundle's ordering.
type OrderedHit = ContextHit & { order: number };

/**
 * Pack hits into a token budget. `hits` must arrive in rank order (the output
 * of `rank`); the bundle keeps that order, so what fits first is what ranked
 * first. Deduplicates by content_hash, merges adjacent ranges in the same
 * file, then takes hits until the budget is spent and reports what didn't fit.
 * The budget comes from the caller — the provider's `contextWindowBudget`,
 * never `maxContextWindow`.
 */
export function selectContext(
  hits: ReadonlyArray<SearchResult>,
  budget: number,
): ContextSelection {
  // 1. Drop duplicates by content_hash: the same text reached through two
  // signals is one chunk, not two.
  const seen = new Set<string>();
  const unique: OrderedHit[] = [];
  hits.forEach((hit, order) => {
    if (seen.has(hit.content_hash)) return;
    seen.add(hit.content_hash);
    unique.push({
      path: hit.path,
      start_line: hit.start_line,
      end_line: hit.end_line,
      token_estimate: hit.token_estimate,
      hit,
      order,
    });
  });

  // 2. Merge adjacent ranges per file, then restore global rank order by the
  // earliest position any merged member held.
  const merged = mergeAdjacent(unique).sort((a, b) => a.order - b.order);

  // 3. Pack in rank order. A hit that no longer fits is dropped, not skipped
  // over for a smaller one — the bundle stays in rank order.
  const selected: ContextHit[] = [];
  let used = 0;
  let dropped = 0;
  for (const entry of merged) {
    if (used + entry.token_estimate > budget) {
      dropped++;
      continue;
    }
    selected.push({
      path: entry.path,
      start_line: entry.start_line,
      end_line: entry.end_line,
      token_estimate: entry.token_estimate,
      hit: entry.hit,
    });
    used += entry.token_estimate;
  }

  return { selected, dropped };
}

function mergeAdjacent(hits: OrderedHit[]): OrderedHit[] {
  const byPath = new Map<string, OrderedHit[]>();
  for (const hit of hits) {
    const list = byPath.get(hit.path);
    if (list) list.push(hit);
    else byPath.set(hit.path, [hit]);
  }

  const merged: OrderedHit[] = [];
  for (const list of byPath.values()) {
    list.sort((a, b) => a.start_line - b.start_line);
    let current: OrderedHit | null = null;
    for (const hit of list) {
      if (current === null) {
        current = hit;
      } else if (hit.start_line - current.end_line <= MERGE_GAP_LINES) {
        current = {
          path: current.path,
          start_line: current.start_line,
          end_line: Math.max(current.end_line, hit.end_line),
          // Merging two ranges costs the sum of their estimates.
          token_estimate: current.token_estimate + hit.token_estimate,
          hit: current.hit,
          order: Math.min(current.order, hit.order),
        };
      } else {
        merged.push(current);
        current = hit;
      }
    }
    if (current) merged.push(current);
  }
  return merged;
}
