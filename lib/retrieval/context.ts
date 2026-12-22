import type { SearchResult } from "./rank";

/** Information needed for context budgeting. */
export interface ContextHit {
  path: string;
  start_line: number;
  end_line: number;
  token_estimate: number;
  content_hash: string;
  /** Original hit for merging ranges */
  hit: SearchResult;
}

/**
 * Select a context bundle fitting within the token budget.
 * - Deduplicates by content_hash (keeps first occurrence).
 * - Merges adjacent ranges in the same file (gap ≤ 5 lines).
 * - Packs hits in range length order (shortest first) until budget is exhausted.
 * Returns the selected hits and the count of dropped hits.
 */
export function selectContext(
  hits: ReadonlyArray<SearchResult>,
  budget: number
): {
  selected: ContextHit[];
  dropped: number;
} {
  // 1. Deduplicate by content_hash (keep first)
  const seen = new Set<string>();
  const deduped: ContextHit[] = [];
  for (const hit of hits) {
    if (!seen.has(hit.content_hash)) {
      seen.add(hit.content_hash);
      deduped.push({
        path: hit.path,
        start_line: hit.start_line,
        end_line: hit.end_line,
        token_estimate: hit.token_estimate,
        content_hash: hit.content_hash,
        hit,
      });
    }
  }

  // 2. Merge adjacent ranges in the same file (gap ≤ 5 lines)
  const merged = mergeAdjacent(deduped);

  // 3. Sort by token_estimate (smallest first), then start_line
  const sorted = merged.sort((a, b) => {
      const tokenDiff = a.token_estimate - b.token_estimate;
      if (tokenDiff !== 0) return tokenDiff;
    return a.start_line - b.start_line;
  });

  // 4. Pack until budget is spent
  const selected: ContextHit[] = [];
  let used = 0;
  let dropped = 0;

  for (const ctx of sorted) {
    if (used + ctx.token_estimate > budget) {
      dropped++;
      continue;
    }
    selected.push(ctx);
    used += ctx.token_estimate;
  }

  return { selected, dropped };
}

/**
 * Merge adjacent ranges in the same file.
 * Adjacent means gap ≤ 5 lines between end_line and next start_line.
 */
function mergeAdjacent(hits: ContextHit[]): ContextHit[] {
  if (hits.length === 0) return [];

  // Group by path
  const byPath = new Map<string, ContextHit[]>();
  for (const hit of hits) {
    const list = byPath.get(hit.path) ?? [];
    list.push(hit);
    byPath.set(hit.path, list);
  }

  const merged: ContextHit[] = [];
  for (const [, list] of byPath) {
    // Sort by start_line
    list.sort((a, b) => a.start_line - b.start_line);

    let current: ContextHit | null = null;
    for (const hit of list) {
      if (current === null) {
        current = hit;
      } else if (hit.start_line - current.end_line <= 5) {
        // Merge: extend end_line, sum token_estimate
              const mergedCurrent: ContextHit = {
                path: current.path,
                start_line: current.start_line,
          end_line: Math.max(current.end_line, hit.end_line),
          token_estimate: current.token_estimate + hit.token_estimate,
                content_hash: current.content_hash,
                hit: current.hit,
        };
              current = mergedCurrent;
      } else {
        merged.push(current);
        current = hit;
      }
    }
    if (current) merged.push(current);
  }

  return merged;
}