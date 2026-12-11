import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { parseC } from "./c.ts";
import type { CandidateFile } from "../walk.ts";

function candidate(root: string, file: string, content: string): CandidateFile {
  return {
    path: file,
    absolutePath: path.resolve(root, file),
    module: path.posix.dirname(file),
    content,
    bytes: Buffer.byteLength(content),
    lines: content.split("\n").length,
    hash: "",
    reachedBy: null,
    project: ".",
  };
}

async function withRoot<T>(
  files: Readonly<Record<string, string>>,
  run: (root: string) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(path.join(process.cwd(), ".c-adapter-test-"));
  try {
    for (const [file, contents] of Object.entries(files)) {
      const absolute = path.join(root, ...file.split("/"));
      await mkdir(path.dirname(absolute), { recursive: true });
      await writeFile(absolute, contents, "utf8");
    }
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("resolves quote includes against repository headers and extracts C declarations", async () => {
  const result = await withRoot({}, (root) => parseC(root, [
    candidate(root, "src/main.c", '#include "api.h"\nint call_api(void) { return api(); }\n'),
    candidate(root, "src/api.h", "typedef struct { int value; } Record;\nint api(void);\n"),
  ]));

  assert.deepEqual(result.files, ["src/main.c", "src/api.h"]);
  assert.deepEqual(result.edges, [{
    source: "src/main.c",
    target: "src/api.h",
    kind: "import",
    typeOnly: false,
    specifier: "api.h",
    line: 1,
  }]);
  assert.deepEqual(result.coverage.imports, {
    seen: 1,
    internal: 1,
    external: 0,
    excluded: 0,
    unresolved: 0,
  });
  assert.equal(result.relationships.length, 0);
  assert.ok(result.symbols.some((symbol) =>
    symbol.name === "Record" && symbol.kind === "class" && symbol.location.line === 1));
  assert.ok(result.symbols.some((symbol) =>
    symbol.name === "api" && symbol.kind === "function" && symbol.location.file === "src/api.h"));
  assert.ok(result.symbols.some((symbol) =>
    symbol.name === "call_api" && symbol.kind === "function" && symbol.location.line === 2));
});

test("reads compile_commands include directories as data for system includes", async () => {
  const result = await withRoot({
    "compile_commands.json": JSON.stringify([{
      directory: ".",
      file: "src/main.c",
      arguments: ["cc", "-I", "include", "-c", "src/main.c"],
    }]),
  }, (root) => parseC(root, [
    candidate(root, "src/main.c", "#include <api.h>\n#include <stdio.h>\n"),
    candidate(root, "include/api.h", "struct Api {};\n"),
  ]));

  assert.equal(result.edges.length, 1);
  assert.equal(result.edges[0]?.target, "include/api.h");
  assert.deepEqual(result.externalReferences, [{
    from: "src/main.c",
    specifier: "stdio.h",
    line: 2,
    kind: "builtin",
  }]);
  assert.equal(result.coverage.imports.internal, 1);
  assert.equal(result.coverage.imports.external, 1);
  assert.equal(result.coverage.external.builtin, 1);
});

test("reads CMake include directories and project metadata without executing CMake", async () => {
  const result = await withRoot({
    "CMakeLists.txt": "project(sample LANGUAGES C)\n",
    "src/CMakeLists.txt": 'include_directories("${CMAKE_CURRENT_SOURCE_DIR}/../shared")\n',
  }, (root) => parseC(root, [
    candidate(root, "src/main.c", '#include "common.h"\n'),
    candidate(root, "shared/common.h", "struct Common {};\n"),
  ]));

  assert.equal(result.edges[0]?.target, "shared/common.h");
  assert.deepEqual(result.packages, [{
    path: ".",
    language: "c",
    name: "sample",
    frameworks: [],
    entryPoints: [],
  }]);
});

test("reports missing and ambiguous include targets without guessing", async () => {
  const result = await withRoot({
    "CMakeLists.txt": "include_directories(one two)\n",
  }, (root) => parseC(root, [
    candidate(root, "src/main.c", '#include "missing.h"\n#include <common.h>\n#include <external.h>\n#include MACRO_HEADER\n'),
    candidate(root, "one/common.h", "struct One {};\n"),
    candidate(root, "two/common.h", "struct Two {};\n"),
  ]));

  assert.deepEqual(result.edges, []);
  assert.equal(result.coverage.imports.seen, 4);
  assert.equal(result.coverage.imports.unresolved, 4);
  assert.deepEqual(result.unresolvedReferences.map((reference) => ({
    specifier: reference.specifier,
    status: reference.status,
  })), [
    { specifier: "missing.h", status: "unresolved" },
    { specifier: "common.h", status: "ambiguous" },
    { specifier: "external.h", status: "unresolved" },
    { specifier: "MACRO_HEADER", status: "unresolved" },
  ]);
  assert.deepEqual(result.coverage.unresolvedByReason, {
    "unresolved-include": 3,
    "ambiguous-language-reference": 1,
  });
});

test("resolves target-scoped include directories only for listed sources", async () => {
  const result = await withRoot({
    "CMakeLists.txt": "add_library(core src/main.c)\ntarget_include_directories(core PRIVATE include)\n",
  }, (root) => parseC(root, [
    candidate(root, "src/main.c", '#include "api.h"\n'),
    candidate(root, "include/api.h", "struct Api {};\n"),
    candidate(root, "other/unrelated.c", '#include "api.h"\n'),
  ]));

  assert.deepEqual(result.edges.map((edge) => edge.source), ["src/main.c"]);
  assert.equal(result.coverage.imports.unresolved, 1);
});

test("reports malformed compile database JSON with its configuration filename", async () => {
  await withRoot({ "compile_commands.json": "{ not json" }, async (root) => {
    await assert.rejects(
      parseC(root, [candidate(root, "src/main.c", "int main(void) { return 0; }\n")]),
      /compile_commands\.json/,
    );
  });
});
