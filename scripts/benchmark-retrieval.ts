// Benchmarks chunk building and ranking over generated trees of 10 / 100 /
// 500 files, printing one JSON line per size — the same shape as
// benchmark-ingestion.ts. Run with `pnpm benchmark-retrieval`.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { buildChunks } from "../lib/retrieval/chunks.ts";
import { rank } from "../lib/retrieval/rank.ts";
import { selectContext } from "../lib/retrieval/context.ts";
import { parseSelection, selectFiles } from "../lib/parser/index.ts";

const sizes = [
  { name: "small", files: 10 },
  { name: "medium", files: 100 },
  { name: "large", files: 500 },
] as const;

for (const size of sizes) {
  const root = await mkdtemp(path.join(tmpdir(), `cartograph-bench-retrieval-${size.name}-`));
  try {
    // Python, not TypeScript: the parser currently extracts symbols for
    // Python and the static languages only, and the benchmark should measure
    // symbol chunking, not just module chunks.
    await mkdir(path.join(root, "src"), { recursive: true });
    for (let i = 0; i < size.files; i++) {
      const content = i === 0
        ? "index = 1\n"
        : `from file_${i - 1} import index\n\n\ndef value_${i}():\n    return index + ${i}\n`;
      await writeFile(path.join(root, "src", `file_${i}.py`), content);
    }

    // The same select/parse split indexAnalysis sees, so the chunking input
    // is exactly what the pipeline would hand it.
    const selection = selectFiles(root);
    const parsed = await parseSelection(selection);

    const chunkStarted = performance.now();
    const contents = new Map(
      selection.walk.candidates.map((file) => [file.path, file.content]),
    );
    const chunks = buildChunks(selection.walk.candidates, parsed.analysis.symbols, contents);
    const chunkMs = performance.now() - chunkStarted;

    const rankStarted = performance.now();
    const hits = chunks.slice(0, 100).map((chunk, index) => ({
      path: chunk.path,
      start_line: chunk.start_line,
      end_line: chunk.end_line,
      symbol_name: chunk.symbol_name,
      symbol_kind: chunk.symbol_kind,
      content_hash: chunk.content_hash,
      token_estimate: Math.ceil(chunk.body.length / 4),
      lexical: 1 - index / 100,
      exact: chunk.symbol_name === "value_1",
      pathMatch: chunk.path.includes("file_1"),
      graphHop: 0,
      importance: 1,
      doc: false,
    }));
    const ranked = rank(hits);
    const bundle = selectContext(ranked, 4_000);
    const rankMs = performance.now() - rankStarted;

    console.log(JSON.stringify({
      repository: size.name,
      requestedFiles: size.files,
      parsedFiles: parsed.files.length,
      candidates: selection.walk.candidates.length,
      chunks: chunks.length,
      symbolChunks: chunks.filter((chunk) => chunk.chunk_kind === "symbol").length,
      chunkMs: Math.round(chunkMs * 100) / 100,
      rankedHits: ranked.length,
      bundleSelected: bundle.selected.length,
      bundleDropped: bundle.dropped,
      rankMs: Math.round(rankMs * 100) / 100,
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
