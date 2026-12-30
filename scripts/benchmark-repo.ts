import path from "node:path";
import { parseRepository } from "../lib/parser/index.ts";

// Measures the parser on a real repository checkout.
//   node --experimental-strip-types scripts/benchmark-repo.ts <repo-root> [large] [maxFiles]

const root = process.argv[2];
if (!root) throw new Error("usage: benchmark-repo.ts <repo-root> [large] [maxFiles]");
const large = process.argv[3] === "large";
const maxFiles = process.argv[4] ? Number(process.argv[4]) : undefined;

const before = process.memoryUsage();
let peakRss = before.rss;
const timer = setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 20);

const started = performance.now();
const result = await parseRepository(
  path.resolve(root),
  large ? { mode: "large", ...(maxFiles ? { maxFiles } : {}) } : undefined,
);
const elapsed = performance.now() - started;
clearInterval(timer);
const after = process.memoryUsage();
peakRss = Math.max(peakRss, after.rss);

const unresolved = result.edges.filter((edge) => edge.resolutionStatus === "unresolved").length;
console.log(JSON.stringify({
  repository: path.basename(path.resolve(root)),
  mode: large ? "large" : "standard",
  elapsedMs: Math.round(elapsed),
  peakRssMb: Math.round(peakRss / 1024 / 1024),
  heapDeltaMb: Math.max(0, Math.round((after.heapUsed - before.heapUsed) / 1024 / 1024)),
  filesFound: result.coverage.files.found,
  parsedFiles: result.files.length,
  skippedFiles: result.coverage.files.skipped,
  edges: result.edges.length,
  unresolvedEdges: unresolved,
  complete: result.coverage.sampling?.complete ?? true,
  omittedFiles: result.coverage.sampling?.omittedFiles ?? 0,
  msPerFile: result.files.length > 0 ? Math.round((elapsed / result.files.length) * 10) / 10 : 0,
}, null, 2));
