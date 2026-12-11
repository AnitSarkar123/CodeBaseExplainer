import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
    assert.equal(getLanguageAdapter("cmd/main.go")?.id, "go");
    assert.equal(getLanguageAdapter("src/lib.rs")?.id, "rust");
    assert.equal(getLanguageAdapter("src/Main.java")?.id, "java");
    assert.equal(getLanguageAdapter("include/api.hpp")?.id, "cpp");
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

  assert.equal(getLanguageAdapter("main.rs")?.id, "rust");
});

test("parses Go, Rust, Java, C and C++ together with independent coverage", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cartograph-native-languages-"));
  const sources: Record<string, string> = {
    "go.work": "go 1.24\nuse ./go\n",
    "go/go.mod": "module example.com/cartograph\n\ngo 1.24\n",
    "go/main.go": 'package main\nimport "example.com/cartograph/internal"\nfunc main() { go internal.Run(); ch := make(chan int); ch <- 1 }\n',
    "go/internal/run.go": "package internal\nfunc Run() {}\n",
    "rust/Cargo.toml": '[package]\nname = "sample"\nversion = "0.1.0"\n',
    "rust/src/lib.rs": "mod util;\nuse crate::util::run;\npub trait Engine { fn execute(&self); }\npub struct App;\nimpl Engine for App { fn execute(&self) { run(); } }\n",
    "rust/src/util.rs": "pub fn run() {}\n",
    "java/pom.xml": "<project><groupId>org.demo</groupId><artifactId>demo</artifactId></project>\n",
    "java/src/main/java/org/demo/Base.java": "package org.demo;\npublic class Base {}\n",
    "java/src/main/java/org/demo/Api.java": "package org.demo;\nimport org.demo.Base;\npublic class Api extends Base implements Runnable { public void run() {} }\n",
    "c/include/api.h": "int call(void);\n",
    "c/src/main.c": '#include "../include/api.h"\nint main(void) { return call(); }\n',
    "cpp/CMakeLists.txt": "project(cppdemo)\n",
    "cpp/include/box.hpp": "template<class T> class Box { T value; };\n",
    "cpp/src/main.cpp": '#include "../include/box.hpp"\nnamespace demo { int run() { return 0; } }\n',
  };
  try {
    for (const [filePath, content] of Object.entries(sources)) {
      const absolute = path.join(root, filePath);
      await mkdir(path.dirname(absolute), { recursive: true });
      await writeFile(absolute, content);
    }

    const result = await parseRepository(root);
    const languages = result.analysis.symbols.map((symbol) => symbol.language);
    for (const language of ["go", "rust", "java", "c", "cpp"] as const) {
      assert.ok(languages.includes(language), `expected symbols for ${language}`);
      const coverage = result.coverage.byLanguage[language];
      assert.ok(coverage);
      assert.equal(coverage.found, coverage.parsed + coverage.skipped);
      assert.ok(coverage.parsed > 0);
    }
    assert.ok(result.analysis.relationships.some((relationship) =>
      relationship.from === "go/main.go" &&
      relationship.to === "go/internal/run.go" &&
      relationship.status === "resolved"));
    assert.ok(result.edges.some((edge) =>
      edge.source === "java/src/main/java/org/demo/Api.java" && edge.target === "java/src/main/java/org/demo/Base.java"));
    assert.ok(result.edges.some((edge) => edge.source === "c/src/main.c" && edge.target === "c/include/api.h"));
    assert.ok(result.edges.some((edge) =>
      edge.source === "cpp/src/main.cpp" && edge.target === "cpp/include/box.hpp"));
    assert.equal(result.analysis.relationships.filter((relationship) =>
      relationship.from === "cpp/src/main.cpp" &&
      relationship.to === "cpp/include/box.hpp" &&
      relationship.kind === "import",
    ).length, 1);

    const roundTrip = deserializeParseResult(serializeParseResult(result));
    assert.equal(roundTrip.analysis.symbols.length, result.analysis.symbols.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
