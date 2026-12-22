import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { selectContext } from "./context.ts";
import type { SearchResult } from "./rank.ts";

function result(overrides: Partial<SearchResult> & Pick<SearchResult, "path" | "start_line" | "end_line">): SearchResult {
  return {
    symbol_name: null,
    symbol_kind: null,
    content_hash: `${overrides.path}#${overrides.start_line}`,
    token_estimate: 10,
    score: 0,
    ...overrides,
  };
}

describe("selectContext", () => {
  it("drops duplicates by content_hash", () => {
    const a = result({ path: "a.ts", start_line: 1, end_line: 5 });
    const duplicate = { ...a };
    const { selected } = selectContext([a, duplicate], 100);
    assert.equal(selected.length, 1);
  });

  it("merges adjacent ranges in the same file", () => {
    const first = result({ path: "a.ts", start_line: 1, end_line: 5 });
    const second = result({ path: "a.ts", start_line: 8, end_line: 10 });
    // gap of 2 lines (6..7) is within the 5-line merge gap
    const { selected } = selectContext([first, second], 100);
    assert.equal(selected.length, 1);
    assert.equal(selected[0].start_line, 1);
    assert.equal(selected[0].end_line, 10);
    assert.equal(selected[0].token_estimate, 20);
  });

  it("does not merge ranges separated by more than the gap", () => {
    const first = result({ path: "a.ts", start_line: 1, end_line: 5 });
    const second = result({ path: "a.ts", start_line: 20, end_line: 22 });
    const { selected } = selectContext([first, second], 100);
    assert.equal(selected.length, 2);
  });

  it("packs in rank order and reports what was dropped", () => {
    const hits = [
      result({ path: "a.ts", start_line: 1, end_line: 10 }),
      result({ path: "b.ts", start_line: 1, end_line: 10 }),
      result({ path: "c.ts", start_line: 1, end_line: 10 }),
    ];
    const { selected, dropped } = selectContext(hits, 25);
    assert.deepEqual(selected.map((entry) => entry.path), ["a.ts", "b.ts"]);
    assert.equal(dropped, 1);
  });

  it("keeps rank order across files after merging", () => {
    const hits = [
      result({ path: "b.ts", start_line: 1, end_line: 5 }),
      result({ path: "b.ts", start_line: 7, end_line: 9 }),
      result({ path: "a.ts", start_line: 1, end_line: 2 }),
    ];
    const { selected } = selectContext(hits, 100);
    assert.deepEqual(selected.map((entry) => entry.path), ["b.ts", "a.ts"]);
  });

  it("merges before packing so merged ranges fit or drop as one", () => {
    const hits = [
      result({ path: "a.ts", start_line: 1, end_line: 5 }),
      result({ path: "a.ts", start_line: 7, end_line: 9 }),
    ];
    // Each half fits in 12 but the merged 20-estimate range does not.
    const { selected, dropped } = selectContext(hits, 12);
    assert.equal(selected.length, 0);
    assert.equal(dropped, 1);
  });
});
