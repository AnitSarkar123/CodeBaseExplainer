import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { parseRepository } from "./index.ts";
import { deserializeParseResult, serializeParseResult } from "./contract.ts";
import {
  getLanguageAdapter,
  registerLanguageAdapter,
  type LanguageAdapter,
} from "./registry.ts";

test("retains JavaScript and TypeScript import edges in a mixed repository", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cartograph-mixed-"));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "pkg"), { recursive: true });
    await writeFile(path.join(root, "src", "main.ts"), "import { value } from './value';\n");
    await writeFile(path.join(root, "src", "value.js"), "export const value = 1;\n");
    await writeFile(path.join(root, "pkg", "__init__.py"), "");
    await writeFile(path.join(root, "pkg", "main.py"), "from .worker import run\nimport os\n");
    await writeFile(path.join(root, "pkg", "worker.py"), "def run():\n    return 1\n");

    const result = await parseRepository(root);
    assert.equal(getLanguageAdapter("src/main.ts")?.id, "typescript");
    assert.equal(getLanguageAdapter("pkg/main.py")?.id, "python");
    assert.ok(result.edges.some((edge) =>
      edge.source === "src/main.ts" && edge.target === "src/value.js"));
    assert.ok(result.edges.some((edge) =>
      edge.source === "pkg/main.py" && edge.target === "pkg/worker.py"));
    assert.equal(result.coverage.imports.external.builtin, 1);
    assert.ok(result.analysis.relationships.some((relationship) =>
      relationship.status === "resolved" && relationship.evidence.includes(".worker")));

    const roundTrip = deserializeParseResult(serializeParseResult(result));
    assert.equal(roundTrip.analysis.symbols.some((symbol) => symbol.name === "run"), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("language registry supports future language adapters", () => {
  const adapter: LanguageAdapter = {
    id: "python",
    displayName: "Duplicate test adapter",
    extensions: [".future"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => filePath.endsWith(".future"),
  };
  assert.throws(() => registerLanguageAdapter(adapter), /already registered/);

  assert.equal(getLanguageAdapter("main.rs"), null);
});
