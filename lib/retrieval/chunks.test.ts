import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildChunks } from "./chunks.ts";
import type { UnifiedSymbol } from "../parser/types.ts";
import type { CandidateFile } from "../parser/walk.ts";

function file(path: string, content: string): CandidateFile {
  return {
    path,
    absolutePath: `/repo/${path}`,
    module: "test",
    content,
    bytes: content.length,
    lines: content.split("\n").length,
    hash: "hash",
    reachedBy: null,
    project: ".",
  };
}

function symbol(name: string, line: number, endLine: number | null, filePath = "a.ts"): UnifiedSymbol {
  return {
    name,
    qualifiedName: `a.${name}`,
    kind: "function",
    language: "typescript",
    location: { file: filePath, line, endLine },
    exported: true,
    evidence: ["declaration"],
    filePath,
  };
}

describe("buildChunks", () => {
  it("creates one symbol chunk spanning the symbol's lines", () => {
    const content = "export function a() {\n  return 1;\n}\n";
    const chunks = buildChunks([file("a.ts", content)], [symbol("a", 1, 3)], new Map([["a.ts", content]]));
    const symbolChunk = chunks.find((chunk) => chunk.chunk_kind === "symbol");
    assert.ok(symbolChunk);
    assert.equal(symbolChunk.start_line, 1);
    assert.equal(symbolChunk.end_line, 3);
    assert.equal(symbolChunk.symbol_name, "a");
    assert.equal(
      symbolChunk.content_hash,
      createHash("sha256").update("export function a() {\n  return 1;\n}").digest("hex"),
    );
  });

  it("fills the gap between symbols with the module chunk so no line is unsearchable", () => {
    const content = "const before = 1;\nexport function a() {\n  return 1;\n}\nconst after = 2;\n";
    const chunks = buildChunks([file("a.ts", content)], [symbol("a", 2, 4)], new Map([["a.ts", content]]));
    assert.equal(chunks.length, 2);
    const moduleChunk = chunks.find((chunk) => chunk.chunk_kind === "module");
    assert.ok(moduleChunk);
    assert.equal(moduleChunk.start_line, 1);
    assert.equal(moduleChunk.end_line, 5);
  });

  it("resolves a symbol with endLine null to the line before the next symbol", () => {
    const content = "export function a() {\n  return 1;\n}\nexport function b() {\n  return 2;\n}\n";
    const chunks = buildChunks(
      [file("a.ts", content)],
      [symbol("a", 1, null), symbol("b", 4, 6)],
      new Map([["a.ts", content]]),
    );
    const a = chunks.find((chunk) => chunk.symbol_name === "a");
    assert.ok(a);
    assert.equal(a.end_line, 3, "a runs to the line before b starts");
  });

  it("resolves a trailing symbol with endLine null to end of file", () => {
    const content = "export function a() {\n  return 1;\n}\nconst tail = 2;\n";
    const chunks = buildChunks([file("a.ts", content)], [symbol("a", 1, null)], new Map([["a.ts", content]]));
    const a = chunks.find((chunk) => chunk.symbol_name === "a");
    assert.ok(a);
    assert.equal(a.end_line, 4);
  });

  it("handles monorepo paths independently", () => {
    const contentA = "export function a() {}\n";
    const contentB = "export function b() {}\n";
    const files = [file("packages/one/a.ts", contentA), file("packages/two/b.ts", contentB)];
    const symbols = [symbol("a", 1, 1, "packages/one/a.ts"), symbol("b", 1, 1, "packages/two/b.ts")];
    const contents = new Map([
      ["packages/one/a.ts", contentA],
      ["packages/two/b.ts", contentB],
    ]);
    const chunks = buildChunks(files, symbols, contents);
    assert.equal(chunks.filter((chunk) => chunk.chunk_kind === "symbol").length, 2);
    assert.ok(chunks.every((chunk) => chunk.path.startsWith("packages/")));
  });

  it("merges overlapping symbol ranges instead of emitting colliding rows", () => {
    const content = "export function a() {\n  return 1;\n}\n";
    // Two symbols claiming the same start line would collide on the unique index.
    const symbols = [symbol("a", 1, 3), { ...symbol("a", 1, 3), qualifiedName: "a.alias" }];
    const chunks = buildChunks([file("a.ts", content)], symbols, new Map([["a.ts", content]]));
    const symbolChunks = chunks.filter((chunk) => chunk.chunk_kind === "symbol");
    assert.equal(symbolChunks.length, 1);
    assert.equal(symbolChunks[0].end_line, 3);
  });

  it("skips files whose content was not provided", () => {
    const chunks = buildChunks([file("a.ts", "export const x = 1;\n")], [], new Map());
    assert.equal(chunks.length, 0);
  });
});
