import { describe, it, expect } from "node:test";
import { selectContext } from "./context.ts";

describe("selectContext", () => {
  it("deduplicates by content_hash", () => {
    const hits = [
      { path: "a.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc", hit: {} as any },
      { path: "b.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "def", hit: {} as any },
      { path: "c.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc", hit: {} as any },
    ];
    const { selected, dropped } = selectContext(hits, 2);
    expect(selected).toHaveLength(2);
    expect(dropped).toBe(1);
    // First occurrence of "abc" kept, second dropped
    expect(selected[0].content_hash).toBe("abc");
    expect(selected[1].content_hash).toBe("def");
  });

  it("merges adjacent ranges in same file", () => {
    const hits = [
      { path: "a.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc", hit: {} as any },
      { path: "a.ts", start_line: 3, end_line: 4, token_estimate: 1, content_hash: "def", hit: {} as any },
    ];
    const { selected, dropped } = selectContext(hits, 3);
    // Adjacent ranges (gap ≤ 5) should be merged
    expect(selected).toHaveLength(1);
    expect(selected[0].start_line).toBe(1);
    expect(selected[0].end_line).toBe(4);
    expect(selected[0].token_estimate).toBe(2);
    expect(dropped).toBe(0);
  });

  it("stops at token budget", () => {
    const hits = [
      { path: "a.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc", hit: {} as any },
      { path: "b.ts", start_line: 1, end_line: 2, token_estimate: 2, content_hash: "def", hit: {} as any },
      { path: "c.ts", start_line: 1, end_line: 2, token_estimate: 3, content_hash: "ghi", hit: {} as any },
    ];
    const { selected, dropped } = selectContext(hits, 3);
    expect(selected).toHaveLength(2);
    expect(dropped).toBe(1);
    // Order by token_estimate (smallest first) – a (1) + b (2) = 3, c dropped
    expect(selected[0].content_hash).toBe("abc");
    expect(selected[1].content_hash).toBe("def");
  });
});