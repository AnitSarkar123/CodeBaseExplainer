import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseRepository } from "../lib/parser/index.ts";

const sizes = [
  { name: "small", files: 10 },
  { name: "medium", files: 100 },
  { name: "large", files: 500 },
] as const;

for (const size of sizes) {
  const root = await mkdtemp(path.join(tmpdir(), `cartograph-bench-${size.name}-`));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    for (let i = 0; i < size.files; i++) {
      const content = i === 0
        ? "export const index = 1;\n"
        : `import { index } from "./file-${i - 1}";\nexport const value${i} = index + ${i};\n`;
      await writeFile(path.join(root, "src", `file-${i}.ts`), content);
    }
    const before = process.memoryUsage();
    const started = performance.now();
    const result = await parseRepository(root);
    const elapsed = performance.now() - started;
    const after = process.memoryUsage();
    console.log(JSON.stringify({
      repository: size.name,
      requestedFiles: size.files,
      parsedFiles: result.files.length,
      edges: result.edges.length,
      elapsedMs: Math.round(elapsed),
      heapDeltaMb: Math.max(0, Math.round((after.heapUsed - before.heapUsed) / 1024 / 1024)),
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
