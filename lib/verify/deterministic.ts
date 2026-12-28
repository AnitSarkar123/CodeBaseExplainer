import { sceneGroundingIssues } from "../course/validate.ts";
import { symbolKey, type CourseGrounding } from "../course/schema.ts";
import { validateLesson } from "../lesson/validate.ts";
import { edgeKey, type VerificationEvidence } from "./evidence.ts";
import type { CitationCheck, CitationRef, ExtractedClaim, VerificationIssue } from "./types.ts";

// Deterministic checks. These are the only checks that can mark a claim
// "verified": does the cited file exist, does the symbol exist, does the line
// range fit the file, does the scene's graph edge exist in the parsed edges?

export function checkCitation(ref: CitationRef, evidence: VerificationEvidence): CitationCheck {
  if (ref.kind === "file") {
    return evidence.files.has(ref.target)
      ? { ref, ok: true }
      : { ref, ok: false, reason: `file "${ref.target}" is not in the stored index` };
  }
  if (ref.kind === "symbol") {
    return evidence.symbols.has(ref.target)
      ? { ref, ok: true }
      : { ref, ok: false, reason: `symbol "${ref.target}" was not found in the symbol index` };
  }
  const info = evidence.files.get(ref.target);
  if (!info) return { ref, ok: false, reason: `file "${ref.target}" is not in the stored index` };
  if (!Number.isInteger(ref.start) || !Number.isInteger(ref.end) || ref.start < 1 || ref.end < ref.start) {
    return { ref, ok: false, reason: `range ${ref.start}-${ref.end} is not valid` };
  }
  if (info.lines !== null && ref.end > info.lines) {
    return { ref, ok: false, reason: `range ends at line ${ref.end} but ${ref.target} has ${info.lines} lines` };
  }
  return { ref, ok: true };
}

export function checkClaimCitations(claim: ExtractedClaim, evidence: VerificationEvidence): CitationCheck[] {
  return claim.citations.map((ref) => checkCitation(ref, evidence));
}

export function buildGrounding(evidence: VerificationEvidence): CourseGrounding {
  const fileSymbols = new Set<string>();
  for (const [name, file] of evidence.symbols) fileSymbols.add(symbolKey(file, name));
  return {
    files: new Set(evidence.files.keys()),
    symbols: new Set(evidence.symbols.keys()),
    edges: new Set(evidence.edges),
    fileSymbols,
  };
}

/**
 * Validate the embedded visual scene of a lesson: schema plus grounding of
 * every path and static edge against the stored parse.
 */
export function checkLessonScene(lesson: unknown, evidence: VerificationEvidence): VerificationIssue[] {
  if (typeof lesson !== "object" || lesson === null) return [];
  const scene = (lesson as { scene?: unknown }).scene;
  if (scene === undefined) return [];
  const grounding = buildGrounding(evidence);
  const issues: VerificationIssue[] = [];
  const validated = validateLesson(scene);
  if (!validated.ok) {
    for (const error of validated.errors.slice(0, 12)) {
      issues.push({ kind: "invalid-scene", detail: `${error.path}: ${error.message}`, ref: "scene" });
    }
    return issues;
  }
  for (const issue of sceneGroundingIssues(validated.lesson, grounding)) {
    issues.push({ kind: "invalid-scene", detail: `${issue.path}: ${issue.message}`, ref: "scene" });
  }
  return issues;
}

const IDENTIFIER = /`([A-Za-z_][A-Za-z0-9_.]{2,})`/g;

/**
 * Conservative terminology check: a backticked identifier written like a code
 * symbol (snake_case or camelCase) that appears in a claim but exists nowhere
 * in the stored symbols or file paths is flagged as inconsistent terminology.
 */
export function checkTerminology(text: string, evidence: VerificationEvidence): VerificationIssue[] {
  const issues: VerificationIssue[] = [];
  const seen = new Set<string>();
  const files = [...evidence.files.keys()];
  for (const match of text.matchAll(IDENTIFIER)) {
    const name = match[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const looksLikeCode = name.includes("_") || /[a-z][A-Z]/.test(name);
    if (!looksLikeCode) continue;
    const last = name.split(".").pop() ?? name;
    if (evidence.symbols.has(name) || evidence.symbols.has(last)) continue;
    if (files.some((file) => file.includes(last))) continue;
    issues.push({ kind: "inconsistent-terminology", detail: `\`${name}\` is not in the symbol or file index`, ref: name });
    if (issues.length >= 5) break;
  }
  return issues;
}

/** Static graph claim helpers for tests/tools: does an import edge exist? */
export function hasEdge(evidence: VerificationEvidence, from: string, to: string): boolean {
  return evidence.edges.has(edgeKey(from, to));
}
