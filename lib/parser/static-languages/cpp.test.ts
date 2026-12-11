import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CandidateFile } from "../walk.ts";
import { parseCpp } from "./cpp.ts";

function candidate(root: string, filePath: string, content: string): CandidateFile {
  return {
    path: filePath,
    absolutePath: path.resolve(root, filePath),
    module: path.posix.dirname(filePath),
    content,
    bytes: Buffer.byteLength(content),
    lines: content.split("\n").length,
    hash: "",
    reachedBy: null,
    project: ".",
  };
}

async function withTemporaryRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), "cartograph-cpp-"));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("resolves quoted and configured C++ headers without guessing system headers", async () => {
  await withTemporaryRoot(async (root) => {
    const files = [
      candidate(root, "src/main.cpp", [
        '#include "local.hpp"',
        "#include <configured.hpp>",
        "#include <compiled.hpp>",
        "#include <shared.hpp>",
        "#include <string>",
        '#include "missing.hpp"',
        "int main() { return 0; }",
        "",
      ].join("\n")),
      candidate(root, "src/local.hpp", "#pragma once\n"),
      candidate(root, "include/configured.hpp", "#pragma once\n"),
      candidate(root, "build/generated/compiled.hpp", "#pragma once\n"),
      candidate(root, "include/shared.hpp", "#pragma once\n"),
      candidate(root, "build/generated/shared.hpp", "#pragma once\n"),
    ];
    writeFileSync(path.join(root, "compile_commands.json"), JSON.stringify([{
      directory: ".",
      file: "src/main.cpp",
      arguments: ["c++", "-I", "build/generated", "-c", "src/main.cpp"],
    }]));
    writeFileSync(path.join(root, "CMakeLists.txt"), [
      "project(CartographFixture)",
      'include_directories("${CMAKE_CURRENT_SOURCE_DIR}/include")',
    ].join("\n"));

    const result = await parseCpp(root, files);
    assert.deepEqual(result.edges.map(({ source, target, line }) => ({ source, target, line }))
      .sort((left, right) => left.line - right.line), [
      { source: "src/main.cpp", target: "src/local.hpp", line: 1 },
      { source: "src/main.cpp", target: "include/configured.hpp", line: 2 },
      { source: "src/main.cpp", target: "build/generated/compiled.hpp", line: 3 },
    ]);
    assert.equal(result.coverage.external.builtin, 1);
    assert.equal(result.unresolvedReferences[0]?.status, "ambiguous");
    assert.equal(result.unresolvedReferences[0]?.specifier, "shared.hpp");
    assert.deepEqual(result.packages, [{
      path: ".",
      language: "cpp",
      name: "CartographFixture",
      frameworks: [],
      entryPoints: ["src/main.cpp"],
    }]);
    assert.ok(result.relationships.some((relationship) =>
      relationship.from === "src/main.cpp" &&
      relationship.to === "src/local.hpp" &&
      relationship.location.line === 1,
    ));
    assert.equal(result.unresolvedReferences[1]?.specifier, "missing.hpp");
    assert.equal(result.unresolvedReferences[1]?.location.line, 6);
  });
});

test("does not apply target-scoped CMake include paths to unrelated sources", async () => {
  await withTemporaryRoot(async (root) => {
    writeFileSync(path.join(root, "CMakeLists.txt"), [
      "project(CartographFixture)",
      "target_include_directories(other PRIVATE include)",
    ].join("\n"));
    const result = await parseCpp(root, [
      candidate(root, "src/main.cpp", "#include <hidden.hpp>\n"),
      candidate(root, "include/hidden.hpp", "#pragma once\n"),
    ]);

    assert.deepEqual(result.edges, []);
    assert.equal(result.unresolvedReferences[0]?.specifier, "hidden.hpp");
  });
});

test("extracts namespaced template declarations and exact source ranges", async () => {
  await withTemporaryRoot(async (root) => {
    const source = [
      "namespace outer::inner {",
      "template <typename T>",
      "struct Box {",
      "  T value;",
      "  T get() const;",
      "};",
      "template <typename T>",
      "T identity(T value) { return value; }",
      "}",
      "struct Derived : public outer::inner::Box<int> {};",
      "int main() { return 0; }",
    ].join("\n");
    const result = await parseCpp(root, [candidate(root, "src/model.cpp", source)]);

    const box = result.symbols.find((symbol) => symbol.name === "Box");
    assert.equal(box?.qualifiedName, "outer::inner::Box");
    assert.equal(box?.kind, "class");
    assert.equal(box?.location.line, 3);
    assert.equal(box?.location.endLine, 6);
    assert.deepEqual(box?.evidence, ["template <typename T>"]);

    const method = result.symbols.find((symbol) => symbol.name === "get");
    assert.equal(method?.qualifiedName, "outer::inner::Box::get");
    assert.equal(method?.kind, "method");
    assert.equal(method?.location.line, 5);

    const identity = result.symbols.find((symbol) => symbol.name === "identity");
    assert.equal(identity?.qualifiedName, "outer::inner::identity");
    assert.equal(identity?.kind, "function");
    assert.deepEqual(identity?.evidence, ["template <typename T>"]);
    assert.equal(result.symbols.find((symbol) => symbol.name === "main")?.location.line, 11);
    assert.ok(result.symbols.some((symbol) => symbol.qualifiedName === "outer"));
    assert.ok(result.symbols.some((symbol) => symbol.qualifiedName === "outer::inner"));
    assert.ok(result.relationships.some((relationship) =>
      relationship.from === "Derived" && relationship.kind === "inheritance" && relationship.status === "possible",
    ));
  });
});

test("reports nonstandard includes that are not found in indexed headers", async () => {
  await withTemporaryRoot(async (root) => {
    const result = await parseCpp(
      root,
      [candidate(root, "main.cpp", "#include <vendor/unknown.hpp>\n")],
    );
    assert.deepEqual(result.unresolvedReferences, [{
      from: "main.cpp",
      specifier: "vendor/unknown.hpp",
      status: "possible",
      reason: "No analyzed header matches this include in the repository or statically discovered include directories.",
      location: { file: "main.cpp", line: 1, endLine: 1 },
    }]);
    assert.equal(result.coverage.imports.unresolved, 1);
  });
});

test("reports invalid compile databases instead of silently omitting their paths", async () => {
  await withTemporaryRoot(async (root) => {
    writeFileSync(path.join(root, "compile_commands.json"), "{not json");
    await assert.rejects(
      parseCpp(root, [candidate(root, "main.cpp", "")]),
      /compile_commands\.json/,
    );
  });
});
