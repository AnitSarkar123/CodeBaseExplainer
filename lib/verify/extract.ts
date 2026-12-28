import type { CitationRef, ClaimLabel, ExtractedClaim } from "./types.ts";

// Claim and citation extraction. Deterministic and content-shaped: markdown
// sections carry sentence-level labels ([source], [inferred], [hypothetical])
// and citation markers; course lessons carry a claims[] array plus sources.

function stripCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
}

export function parseCitations(text: string): CitationRef[] {
  const refs: CitationRef[] = [];
  const seen = new Set<string>();
  const add = (ref: CitationRef): void => {
    const key = `${ref.kind}:${ref.target}:${ref.kind === "range" ? `${ref.start}-${ref.end}` : ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };
  for (const match of text.matchAll(/\[\[file:([^\]]+)\]\]/g)) add({ kind: "file", target: match[1].trim() });
  for (const match of text.matchAll(/\[\[symbol:([^\]]+)\]\]/g)) add({ kind: "symbol", target: match[1].trim() });
  for (const match of text.matchAll(/\[([A-Za-z0-9_./-]+):(\d+)(?:-(\d+))?\]/g)) {
    const start = Number(match[2]);
    const end = match[3] ? Number(match[3]) : start;
    add({ kind: "range", target: match[1], start, end });
  }
  return refs;
}

/** Split a markdown body into the sentences that carry a claim label. */
export function extractMarkdownClaims(markdown: string): ExtractedClaim[] {
  const cleaned = stripCodeBlocks(markdown);
  const claims: ExtractedClaim[] = [];
  const labelRe = /\[(source|inferred|hypothetical)\]/gi;
  for (const paragraph of cleaned.split(/\n{2,}/)) {
    const flat = paragraph.replace(/\s+/g, " ").trim();
    if (flat === "" || flat.startsWith("#")) continue;
    let previousEnd = 0;
    labelRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = labelRe.exec(flat)) !== null) {
      const segment = flat.slice(previousEnd, match.index).trim();
      previousEnd = match.index + match[0].length;
      if (segment === "") continue;
      const sentenceParts = segment.split(/(?<=[.!?])\s+(?=[A-Z])/);
      const sentence = sentenceParts[sentenceParts.length - 1].trim().replace(/[.\s]+$/, "");
      if (sentence === "") continue;
      const label = match[1].toLowerCase() as ClaimLabel;
      claims.push({ text: sentence, label, citations: parseCitations(sentence) });
    }
  }
  return claims;
}

type LessonLike = {
  claims?: Array<{ text?: unknown; basis?: unknown }>;
  sources?: Array<{ path?: unknown; lines?: unknown; symbol?: unknown }>;
};

/** A course lesson: every claim inherits the lesson's declared sources. */
export function extractLessonClaims(lesson: unknown): ExtractedClaim[] {
  if (typeof lesson !== "object" || lesson === null) return [];
  const record = lesson as LessonLike;
  const citations: CitationRef[] = [];
  for (const source of Array.isArray(record.sources) ? record.sources : []) {
    if (typeof source?.path !== "string" || source.path === "") continue;
    citations.push({ kind: "file", target: source.path });
    if (typeof source.symbol === "string" && source.symbol !== "") citations.push({ kind: "symbol", target: source.symbol });
    if (Array.isArray(source.lines) && typeof source.lines[0] === "number" && typeof source.lines[1] === "number") {
      citations.push({ kind: "range", target: source.path, start: source.lines[0], end: source.lines[1] });
    }
  }
  const claims: ExtractedClaim[] = [];
  for (const claim of Array.isArray(record.claims) ? record.claims : []) {
    const text = typeof claim?.text === "string" ? claim.text.trim() : "";
    if (text === "") continue;
    const label: ClaimLabel = claim.basis === "static" ? "source" : claim.basis === "runtime" ? "inferred" : "hypothetical";
    claims.push({ text, label, citations: citations.map((ref) => ({ ...ref })) });
  }
  return claims;
}

export function extractClaimsFor(kind: "wiki" | "chat" | "tutor" | "lesson", content: unknown): ExtractedClaim[] {
  if (kind === "lesson") return extractLessonClaims(content);
  return extractMarkdownClaims(typeof content === "string" ? content : "");
}
