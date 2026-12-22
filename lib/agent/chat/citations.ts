import type { Citation } from "./types.ts";

// Citation extraction and validation. The model writes citations as
// `[path:startLine-endLine]` markers; this module keeps only the ones the run
// actually retrieved, and reports the ones it dropped. A citation for a file
// the tools never saw is exactly the hallucination this layer exists to catch.

/** Every path and line range the run's tool calls put on the table. */
export type Evidence = Map<string, { minLine: number; maxLine: number }[]>;

export function recordEvidence(evidence: Evidence, path: string, startLine?: number | null, endLine?: number | null): void {
  if (path === "") return;
  const list = evidence.get(path) ?? [];
  // A path seen without a range (a list_files hit) is still evidence the file
  // exists in this analysis; rangeless entries validate path-only citations.
  list.push({ minLine: startLine ?? 0, maxLine: endLine ?? Number.MAX_SAFE_INTEGER });
  evidence.set(path, list);
}

const MARKER = /\[([^\]\s:]+):(\d+)-(\d+)\]/g;

export type CitationReport = {
  kept: Citation[];
  /** Markers that named a file or range the run never retrieved. */
  dropped: { marker: string; reason: string }[];
  /** True when the answer contains no valid citation at all. */
  cited: boolean;
};

function covered(evidence: Evidence, path: string, start: number, end: number): boolean {
  const ranges = evidence.get(path);
  if (!ranges) return false;
  return ranges.some((range) => start >= range.minLine && end <= range.maxLine);
}

export function validateCitations(answer: string, evidence: Evidence, commitSha: string): CitationReport {
  const kept: Citation[] = [];
  const dropped: { marker: string; reason: string }[] = [];
  for (const match of answer.matchAll(MARKER)) {
    const path = match[1];
    const start = Number(match[2]);
    const end = Number(match[3]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      dropped.push({ marker: match[0], reason: "malformed range" });
      continue;
    }
    if (!evidence.has(path)) {
      dropped.push({ marker: match[0], reason: "path never retrieved in this run" });
      continue;
    }
    if (!covered(evidence, path, start, end)) {
      dropped.push({ marker: match[0], reason: "range outside what was retrieved" });
      continue;
    }
    if (!kept.some((citation) => citation.path === path && citation.startLine === start && citation.endLine === end)) {
      kept.push({ path, startLine: start, endLine: end, commitSha });
    }
  }
  return { kept, dropped, cited: kept.length > 0 };
}
