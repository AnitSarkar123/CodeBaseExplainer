import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { recordEvidence, validateCitations } from "./citations.ts";
import { summarizeDropped, windowHistory } from "./context.ts";

describe("citation validation", () => {
  it("keeps citations the run actually retrieved", () => {
    const evidence = new Map();
    recordEvidence(evidence, "lib/retrieval/rank.ts", 1, 40);
    const report = validateCitations("Ranking is pure [source] [lib/retrieval/rank.ts:10-20].", evidence, "abc");
    assert.equal(report.kept.length, 1);
    assert.equal(report.kept[0].path, "lib/retrieval/rank.ts");
    assert.equal(report.kept[0].commitSha, "abc");
    assert.equal(report.cited, true);
  });

  it("drops citations for paths no tool returned", () => {
    const evidence = new Map();
    recordEvidence(evidence, "known.ts", 1, 5);
    const report = validateCitations("[src/invented.ts:1-2] and [known.ts:2-3].", evidence, "abc");
    assert.equal(report.kept.length, 1);
    assert.equal(report.dropped[0].reason, "path never retrieved in this run");
  });

  it("drops ranges outside what was retrieved", () => {
    const evidence = new Map();
    recordEvidence(evidence, "a.ts", 1, 10);
    const report = validateCitations("see [a.ts:50-60].", evidence, "abc");
    assert.equal(report.kept.length, 0);
    assert.equal(report.dropped[0].reason, "range outside what was retrieved");
  });

  it("drops malformed markers", () => {
    const evidence = new Map();
    recordEvidence(evidence, "a.ts", 1, 10);
    const report = validateCitations("[a.ts:5-2] [a.ts:x-y].", evidence, "abc");
    assert.equal(report.kept.length, 0);
    assert.equal(report.dropped.length, 1, "[a.ts:x-y] is not a citation marker at all, so it is not counted as dropped");
  });

  it("a path-only citation survives when the file was seen without a range", () => {
    const evidence = new Map();
    recordEvidence(evidence, "list/only.ts", null, null);
    const report = validateCitations("listed in [list/only.ts:1-1].", evidence, "abc");
    assert.equal(report.kept.length, 1, "a listed file exists; a 1-1 marker says 'this file', not a range claim");
  });

  it("deduplicates identical citations", () => {
    const evidence = new Map();
    recordEvidence(evidence, "a.ts", 1, 10);
    const report = validateCitations("[a.ts:1-2] and again [a.ts:1-2].", evidence, "abc");
    assert.equal(report.kept.length, 1);
  });
});

describe("history windowing", () => {
  const message = (role: "user" | "assistant", content: string) => ({ role, content }) as never;

  it("keeps the newest messages inside the budget", () => {
    const history = [
      message("user", "q1 ".repeat(100)),
      message("assistant", "a1 ".repeat(100)),
      message("user", "q2"),
      message("assistant", "a2"),
    ];
    const window = windowHistory(history, 60);
    assert.deepEqual(window.kept.map((m) => m.content.trim().slice(0, 2)), ["q2", "a2"]);
    assert.equal(window.dropped.length, 2);
    assert.equal(window.needsSummary, true);
  });

  it("keeps everything when it fits", () => {
    const history = [message("user", "hi"), message("assistant", "hello")];
    const window = windowHistory(history, 10_000);
    assert.equal(window.kept.length, 2);
    assert.equal(window.dropped.length, 0);
    assert.equal(window.needsSummary, false);
  });

  it("never returns an empty window while history exists", () => {
    const history = [message("user", "only ".repeat(500))];
    const window = windowHistory(history, 10);
    assert.equal(window.kept.length, 1, "the newest message always stays");
    assert.equal(window.dropped.length, 0);
  });

  it("summarizes dropped turns mechanically, without a model call", () => {
    const summary = summarizeDropped([
      message("user", "How does the retrieval engine handle chunk boundaries?\nmore detail"),
      message("assistant", "It merges adjacent ranges within five lines."),
      { role: "tool", content: "json noise" } as never,
    ]);
    assert.match(summary, /How does the retrieval engine/);
    assert.match(summary, /merges adjacent ranges/);
    assert.doesNotMatch(summary, /json noise/, "tool payloads are not summarized");
  });
});
