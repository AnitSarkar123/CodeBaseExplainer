// The [[file:path]] / [[symbol:name]] marker system's validator, shared by the
// single-document wiki (phase 16) and the sectioned engine (phase 17): every
// marker is checked against the stored files and symbols, and what doesn't
// resolve is counted, not kept.

const MARKER = /\[\[(file|symbol):([^\]]+)\]\]/g;

export function validateWikiCitations(
  body: string,
  input: { files: Array<{ path: string }>; symbols: Array<{ name: string }> },
): { citations: { path?: string; symbol?: string }[]; dropped: number } {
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
