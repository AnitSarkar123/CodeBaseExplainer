import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseRepository } from "../lib/parser/index.ts";

// Measured ingestion benchmark across repository sizes. It reports wall time,
// peak RSS and JS heap delta for each size — no estimates. Run with:
//   node --experimental-strip-types scripts/benchmark-ingestion.ts

const sizes = [
  { name: "tiny", files: 10 },
  { name: "small", files: 100 },
  { name: "medium", files: 500 },
  { name: "large", files: 1500 },
  { name: "xlarge", files: 3000 },
] as const;

type Row = {
  repository: string;
  files: number;
  mode: string;
  elapsedMs: number;
  peakRssMb: number;
  heapDeltaMb: number;
  candidates: number;
  parsedFiles: number;
  edges: number;
  complete: boolean;
  omittedFiles: number;
};

async function buildFixture(root: string, files: number): Promise<void> {
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "third_party", "vendored"), { recursive: true });
  for (let i = 0; i < files; i++) {
    const content = i === 0
      ? "export const index = 1;\n"
      : `import { index } from "./file-${i - 1}";\nexport const value${i} = index + ${i};\n`;
    await writeFile(path.join(root, "src", `file-${i}.ts`), content);
  }
  await writeFile(path.join(root, "third_party", "vendored", "vendor.ts"), "export const vendor = 1;\n");
}

const rows: Row[] = [];
for (const size of sizes) {
  const root = await mkdtemp(path.join(tmpdir(), `cartograph-bench-${size.name}-`));
  try {
    await buildFixture(root, size.files);
    const before = process.memoryUsage();
    let peakRss = before.rss;
    const timer = setInterval(() => {
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }, 20);
    const started = performance.now();
    const result = await parseRepository(root);
    const elapsed = performance.now() - started;
    clearInterval(timer);
    const after = process.memoryUsage();
    peakRss = Math.max(peakRss, after.rss);
    rows.push({
      repository: size.name,
      files: size.files,
      mode: "standard",
      elapsedMs: Math.round(elapsed),
      peakRssMb: Math.round(peakRss / 1024 / 1024),
      heapDeltaMb: Math.max(0, Math.round((after.heapUsed - before.heapUsed) / 1024 / 1024)),
      candidates: result.coverage.files.parsed,
      parsedFiles: result.files.length,
      edges: result.edges.length,
      complete: result.coverage.sampling?.complete ?? true,
      omittedFiles: result.coverage.sampling?.omittedFiles ?? 0,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Bounded sample mode on the largest fixture: 300 of 3000 files, vendored dir skipped.
const sampleRoot = await mkdtemp(path.join(tmpdir(), "cartograph-bench-sample-"));
try {
  await buildFixture(sampleRoot, 3000);
  const before = process.memoryUsage();
  let peakRss = before.rss;
  const timer = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 20);
  const started = performance.now();
  const result = await parseRepository(sampleRoot, { mode: "large", maxFiles: 300, maxCandidateBytes: 8 * 1024 * 1024, excludedDirs: ["third_party"] });
  const elapsed = performance.now() - started;
  clearInterval(timer);
  const after = process.memoryUsage();
  peakRss = Math.max(peakRss, after.rss);
  rows.push({
    repository: "sampled-3000",
    files: 3000,
    mode: "large",
    elapsedMs: Math.round(elapsed),
    peakRssMb: Math.round(peakRss / 1024 / 1024),
    heapDeltaMb: Math.max(0, Math.round((after.heapUsed - before.heapUsed) / 1024 / 1024)),
    candidates: result.coverage.files.found,
    parsedFiles: result.files.length,
    edges: result.edges.length,
    complete: result.coverage.sampling?.complete ?? true,
    omittedFiles: result.coverage.sampling?.omittedFiles ?? 0,
  });
} finally {
  await rm(sampleRoot, { recursive: true, force: true });
}

for (const row of rows) console.log(JSON.stringify(row));
