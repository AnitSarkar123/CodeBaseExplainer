import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildTree, sliceLines } from "./tools/files.ts";
import { capReach, aggregateModuleGraph, traceCallPath, type CallEdge } from "./tools/graph.ts";
import { toSymbolHit } from "./tools/search.ts";

// The pure cores of the DB-backed tools, pinned without a database.

describe("buildTree", () => {
  it("folds sorted paths into nested directories", () => {
    const { root, truncated } = buildTree(["src/a.ts", "src/lib/b.ts", "readme.md"], 8, 100);
    assert.equal(truncated, false);
    assert.deepEqual(root.children?.map((child) => child.name).sort(), ["readme.md", "src"]);
    const src = root.children?.find((child) => child.name === "src");
    assert.equal(src?.children?.some((child) => child.name === "lib"), true);
  });

  it("marks depth and entry truncation instead of hiding it", () => {
    const paths = ["a/b/c/d/e/f/g.ts", "top.ts"];
    const deep = buildTree(paths, 3, 100);
    assert.equal(deep.truncated, true);
    const many = buildTree(Array.from({ length: 300 }, (_, i) => `f${i}.ts`), 8, 100);
    assert.equal(many.truncated, true);
    assert.equal(many.root.children?.length, 100);
  });
});

describe("sliceLines", () => {
  const text = "one\ntwo\nthree\n";

  it("windows lines with their real numbers", () => {
    const slice = sliceLines(text, 2, 1, 1000);
    assert.deepEqual(slice.lines, [{ line: 2, text: "two" }]);
    assert.equal(slice.truncated, true);
  });

  it("stops at the byte cap, keeping the line it cut", () => {
    const big = "x".repeat(50) + "\n" + "y".repeat(50) + "\n";
    const slice = sliceLines(big, 1, 10, 40);
    assert.equal(slice.lines.length, 1);
    assert.equal(slice.truncated, true);
  });

  it("returns an empty window when the start is past the end", () => {
    const slice = sliceLines(text, 99, 10, 1000);
    assert.deepEqual(slice.lines, []);
    assert.equal(slice.truncated, false, "an empty read is not a truncated read");
  });
});

describe("capReach", () => {
  it("keeps steps inside the node budget and flags the rest", () => {
    const walked = { steps: [["a.ts"], ["b.ts", "c.ts"]], beyond: 0 };
    const capped = capReach("start.ts", 2, walked);
    assert.deepEqual(capped.steps, [["a.ts"], ["b.ts", "c.ts"]]);
    assert.equal(capped.truncated, false);
  });

  it("cuts a step that would exceed the node budget", () => {
    const walked = { steps: [Array.from({ length: 600 }, (_, i) => `f${i}.ts`)], beyond: 0 };
    const capped = capReach("start.ts", 1, walked);
    assert.equal(capped.steps[0].length < 600, true);
    assert.equal(capped.truncated, true);
  });

  it("counts files beyond the depth as truncation, not completeness", () => {
    const capped = capReach("start.ts", 2, { steps: [["a.ts"]], beyond: 7 });
    assert.equal(capped.truncated, true);
    assert.equal(capped.beyond, 7);
  });
});

describe("traceCallPath", () => {
  const edges: CallEdge[] = [
    { from: "a", to: "b", status: "resolved", path: "a.ts", line: 1 },
    { from: "b", to: "c", status: "possible", path: "b.ts", line: 2 },
    { from: "c", to: "d", status: "resolved", path: "c.ts", line: 3 },
    // A cycle that must not trap the search.
    { from: "d", to: "b", status: "resolved", path: "d.ts", line: 4 },
  ];

  it("finds a path and labels unresolved hops as possible", () => {
    const result = traceCallPath(edges, "a", "d", 5, 100);
    assert.equal(result.found, true);
    assert.equal(result.paths[0].nodes.length, 4);
    assert.deepEqual(result.paths[0].nodes.map((node) => node.status), ["start", "resolved", "possible", "resolved"]);
  });

  it("stays absent when no chain exists", () => {
    const result = traceCallPath(edges, "a", "zzz", 5, 100);
    assert.equal(result.found, false);
    assert.deepEqual(result.paths, []);
  });

  it("respects the depth cap and survives cycles", () => {
    const result = traceCallPath(edges, "a", "d", 2, 100);
    assert.equal(result.found, false, "d is three hops out; a shallow walk must not claim it");
    assert.equal(result.truncated, false);
  });

  it("stops at the node budget", () => {
    const result = traceCallPath(edges, "a", "d", 5, 2);
    assert.equal(result.truncated, true);
  });
});

describe("aggregateModuleGraph", () => {
  it("folds file edges into top-level module edges", () => {
    const result = aggregateModuleGraph(
      ["src/a.ts", "src/b.ts", "lib/c.ts"],
      [
        { source: "src/a.ts", target: "lib/c.ts" },
        { source: "src/b.ts", target: "lib/c.ts" },
        { source: "src/a.ts", target: "src/b.ts" }, // intra-module: folded away
      ],
      10,
    );
    assert.equal(result.nodes.length, 2);
    assert.deepEqual(result.edges, [{ from: "src", to: "lib", count: 2 }]);
    assert.equal(result.truncated, false);
  });

  it("marks truncation when nodes exceed the cap", () => {
    const paths = Array.from({ length: 30 }, (_, i) => `m${i}/f.ts`);
    const result = aggregateModuleGraph(paths, [], 10);
    assert.equal(result.nodes.length, 10);
    assert.equal(result.truncated, true);
  });
});

describe("toSymbolHit", () => {
  it("maps a stored row, keeping missing parts missing", () => {
    const hit = toSymbolHit({
      name: "add",
      qualified_name: "lib.math.add",
      kind: "function",
      language: "typescript",
      exported: true,
      doc_comment: null,
      source_range: { start: 3, end: 7 },
      file: { path: "lib/math.ts" },
    });
    assert.equal(hit.path, "lib/math.ts");
    assert.deepEqual([hit.startLine, hit.endLine], [3, 7]);
    assert.equal(hit.hasDocComment, false);
  });

  it("reports an unusable range as null instead of guessing", () => {
    const hit = toSymbolHit({
      name: "x",
      qualified_name: "m.x",
      kind: "variable",
      language: "typescript",
      exported: false,
      doc_comment: null,
      source_range: "not-an-object",
      file: null,
    });
    assert.equal(hit.startLine, null);
    assert.equal(hit.path, "");
  });
});
