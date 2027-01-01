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
  // DeepWiki-style line-pinned citations: [path:start-end]. The path must be
  // in this section's bundle and the range must be a sane ascending range.
  for (const match of body.matchAll(/\[([^\]\s:]+\.\w+):(\d+)-(\d+)\]/g)) {
    const [, path, start, end] = match;
    const first = Number(start);
    const last = Number(end);
    if (paths.has(path) && first >= 1 && last >= first) {
      if (!citations.some((citation) => citation.path === path)) citations.push({ path });
    } else {
      dropped++;
    }
  }
  return { citations, dropped };
}
