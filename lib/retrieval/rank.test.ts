import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { rank, type RetrievalHit } from "./rank.ts";

// Each field is resolved explicitly rather than spread over: a Partial spread
// can clobber a required field with undefined, which TypeScript rightly
// rejects.
function hit(overrides: Partial<RetrievalHit> & Pick<RetrievalHit, "path" | "start_line">): RetrievalHit {
  return {
    path: overrides.path,
    start_line: overrides.start_line,
    end_line: overrides.end_line ?? overrides.start_line,
    symbol_name: overrides.symbol_name ?? null,
    symbol_kind: overrides.symbol_kind ?? null,
    content_hash: overrides.content_hash ?? `${overrides.path}#${overrides.start_line}`,
    token_estimate: 10,
    lexical: overrides.lexical ?? 0,
    exact: overrides.exact ?? false,
    pathMatch: overrides.pathMatch ?? false,
    graphHop: overrides.graphHop ?? 0,
    importance: overrides.importance ?? 0,
    doc: overrides.doc ?? false,
  };
}

describe("rank", () => {
  it("puts an exact identifier match above a body mention", () => {
    const results = rank([
      hit({ path: "src/other.ts", start_line: 10, lexical: 1 }), // body mention, top FTS hit
      hit({ path: "src/handler.ts", start_line: 1, symbol_name: "handler", exact: true }),
    ]);
    assert.equal(results[0].symbol_name, "handler");
  });

  it("resolves an ambiguous name by path match", () => {
    const results = rank([
      hit({ path: "src/unrelated.ts", start_line: 1, symbol_name: "parse", exact: true }),
      hit({ path: "src/parser/parser.ts", start_line: 1, symbol_name: "parse", exact: true, pathMatch: true }),
    ]);
    assert.equal(results[0].path, "src/parser/parser.ts");
  });

  it("resolves an ambiguous name by graph proximity", () => {
    const results = rank([
      hit({ path: "src/far.ts", start_line: 1, symbol_name: "parse", exact: true, graphHop: 3 }),
      hit({ path: "src/near.ts", start_line: 1, symbol_name: "parse", exact: true, graphHop: 1 }),
    ]);
    assert.equal(results[0].path, "src/near.ts");
  });

  it("breaks ties on path, then start_line, deterministically", () => {
    const results = rank([
      hit({ path: "src/b.ts", start_line: 20, lexical: 0.5 }),
      hit({ path: "src/a.ts", start_line: 30, lexical: 0.5 }),
      hit({ path: "src/a.ts", start_line: 10, lexical: 0.5 }),
    ]);
    assert.deepEqual(
      results.map((result) => [result.path, result.start_line]),
      [
        ["src/a.ts", 10],
        ["src/a.ts", 30],
        ["src/b.ts", 20],
      ],
    );
  });

  it("rewards documentation presence and importance without letting them dominate an exact match", () => {
    const documented = hit({ path: "src/doc.ts", start_line: 1, doc: true, importance: 4 });
    const exact = hit({ path: "src/exact.ts", start_line: 1, exact: true });
    const results = rank([documented, exact]);
    assert.equal(results[0].path, "src/exact.ts");
  });
});
