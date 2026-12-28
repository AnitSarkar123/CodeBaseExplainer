import assert from "node:assert/strict";
import test from "node:test";

import { checkLessonScene, checkTerminology, checkCitation } from "./deterministic.ts";
import { edgeKey, type VerificationEvidence } from "./evidence.ts";
import { extractMarkdownClaims, parseCitations } from "./extract.ts";
import { verifyContent } from "./pipeline.ts";
import type { VerificationStatus } from "./types.ts";

const evidence: VerificationEvidence = {
  repository: { owner: "acme", name: "demo" },
  commitSha: "abc1234",
  files: new Map([
    ["src/db.ts", { lines: 120, hash: null }],
    ["src/api.ts", { lines: 80, hash: null }],
  ]),
  symbols: new Map([
    ["query", "src/db.ts"],
    ["getItems", "src/api.ts"],
  ]),
  edges: new Set([edgeKey("src/api.ts", "src/db.ts")]),
  routes: [{ method: "GET", path: "/items", file: "src/api.ts" }],
};

test("extracts labelled claims and their citations", () => {
  const claims = extractMarkdownClaims(
    "The handler calls [[symbol:query]] in [[file:src/db.ts]]. [source]\n\nThis is inferred. [inferred]\n\n```ts\nconst x = 1; [source]\n```",
  );
  assert.equal(claims.length, 2);
  assert.equal(claims[0].label, "source");
  assert.deepEqual(parseCitations("see [src/api.ts:10-20] and [[file:src/db.ts]]"), [
    { kind: "file", target: "src/db.ts" },
    { kind: "range", target: "src/api.ts", start: 10, end: 20 },
  ]);
  assert.equal(claims[1].label, "inferred");
});

test("deterministic citation checks: paths, symbols, ranges", () => {
  assert.equal(checkCitation({ kind: "file", target: "src/api.ts" }, evidence).ok, true);
  assert.equal(checkCitation({ kind: "file", target: "ghost.ts" }, evidence).ok, false);
  assert.equal(checkCitation({ kind: "symbol", target: "query" }, evidence).ok, true);
  assert.equal(checkCitation({ kind: "symbol", target: "missing" }, evidence).ok, false);
  assert.equal(checkCitation({ kind: "range", target: "src/db.ts", start: 10, end: 20 }, evidence).ok, true);
  assert.equal(checkCitation({ kind: "range", target: "src/db.ts", start: 10, end: 200 }, evidence).ok, false);
});

const body = [
  "The handler calls query in the database module. [[file:src/db.ts]] [source]",
  "The API imports the database module. [src/api.ts:1-40] [source]",
  "Missing file claim. [[file:ghost.ts]] [source]",
  "Missing symbol claim. [[symbol:not_real]] [source]",
  "Range past the end of the file. [src/db.ts:100-200] [source]",
  "A deliberately wrong claim. [[file:src/db.ts]] [source]",
  "This is a design opinion. [inferred]",
].join("\n\n");

test("the pipeline verifies deterministically and lets the model only downgrade", async () => {
  const report = await verifyContent(
    { kind: "wiki", ref: "root:test", body },
    evidence,
    {
      mode: "deep",
      modelVerifier: async (claims) => {
        // 6 source claims are passed; index 5 is the deliberately wrong claim.
        return claims.map((claim, index) => ({
          index,
          verdict: claim.text.startsWith("A deliberately wrong") ? "contradicted" : "supported",
          reason: "checked against evidence",
        }));
      },
    },
  );

  const statuses = report.claims.map((claim) => claim.status);
  assert.deepEqual(statuses, [
    "verified",
    "verified",
    "unresolved",
    "unresolved",
    "unresolved",
    "unresolved",
    "inferred",
  ]);
  assert.equal(report.claims[5].modelVerdict, "contradicted");
  assert.equal(report.claims[0].modelVerdict, "supported");
  assert.ok(report.issues.some((issue) => issue.kind === "unsupported-claim"));
  assert.ok(report.issues.some((issue) => issue.kind === "incorrect-citation"));
  assert.equal(report.summary.verified, 2);
  assert.equal(report.summary.inferred, 1);
  assert.equal(report.status, "partially-supported");
  assert.equal(report.modelUsed, true);
});

test("model agreement never promotes an uncited claim to verified", async () => {
  const report = await verifyContent(
    { kind: "wiki", ref: "root:uncited", body: "A confident but uncited claim. [source]" },
    evidence,
    {
      mode: "deep",
      modelVerifier: async (claims) => claims.map((_, index) => ({ index, verdict: "supported", reason: "sounds right" })),
    },
  );
  assert.equal(report.claims[0].status, "unresolved");
  assert.equal(report.claims[0].modelVerdict, "supported");
  assert.equal(report.status, "unresolved");
  assert.ok(report.issues.some((issue) => issue.kind === "missing-coverage"));
});

test("an all-inferred body is reported as inferred, not verified", async () => {
  const report = await verifyContent(
    { kind: "wiki", ref: "root:op", body: "This is likely a trade-off. [inferred]" },
    evidence,
    { useModel: false },
  );
  assert.equal(report.status, "inferred");
});

function lessonWith(scene: Record<string, unknown>): Record<string, unknown> {
  return {
    claims: [{ text: "The API imports the database module", basis: "static" }],
    sources: [{ path: "src/api.ts", symbol: "getItems" }],
    scene,
  };
}

const validScene = {
  version: 1,
  id: "lesson-1",
  title: "One",
  module: "M",
  summary: "s",
  groups: [],
  nodes: [
    { id: "api", label: "API", component: "api", paths: ["src/api.ts"] },
    { id: "db", label: "DB", component: "database", paths: ["src/db.ts"] },
  ],
  edges: [{ id: "e", from: "api", to: "db", basis: "static" }],
  steps: [
    { id: "s1", title: "a", body: "b", actions: [] },
    { id: "s2", title: "a", body: "b", actions: [] },
    { id: "s3", title: "a", body: "b", actions: [] },
  ],
};

test("lesson verification checks the scene schema and graph grounding", async () => {
  const good = await verifyContent(
    { kind: "lesson", ref: "lesson-1", body: "The API imports the database module", lesson: lessonWith(validScene) },
    evidence,
    { useModel: false, mode: "quick" },
  );
  assert.equal(good.claims[0].status, "verified");
  assert.equal(good.summary.sceneIssues, 0);
  assert.equal(good.status, "verified");

  const badScene = {
    ...validScene,
    edges: [{ id: "e", from: "db", to: "api", basis: "static" }],
  };
  const bad = await verifyContent(
    { kind: "lesson", ref: "lesson-1", body: "The API imports the database module", lesson: lessonWith(badScene) },
    evidence,
    { useModel: false, mode: "quick" },
  );
  assert.ok(bad.summary.sceneIssues > 0, "the reversed static edge is not a parsed import");
  assert.equal(bad.status, "partially-supported");
  assert.ok(bad.issues.some((issue) => issue.kind === "invalid-scene"));

  const invalid = checkLessonScene({ scene: { version: 99 } }, evidence);
  assert.ok(invalid.some((issue) => issue.kind === "invalid-scene"));
});

test("terminology check flags unknown code-like identifiers", () => {
  const issues = checkTerminology("The `missing_helper` handles it, and `query` exists.", evidence);
  assert.equal(issues.length, 1);
  assert.match(issues[0].detail, /missing_helper/);
  assert.deepEqual(checkTerminology("The `query` function is stored.", evidence), []);
});

type Fixture = { name: string; expected: VerificationStatus; input: { kind: "wiki"; ref: string; body: string } };

const fixtures: Fixture[] = [
  { name: "correct file", expected: "verified", input: { kind: "wiki", ref: "f1", body: "The API imports the database. [[file:src/api.ts]] [source]" } },
  { name: "correct symbol", expected: "verified", input: { kind: "wiki", ref: "f2", body: "query lives in the db module. [[symbol:query]] [source]" } },
  { name: "correct range", expected: "verified", input: { kind: "wiki", ref: "f3", body: "Lines 1-20 of the db file. [src/db.ts:1-20] [source]" } },
  { name: "invented file", expected: "unresolved", input: { kind: "wiki", ref: "f4", body: "See the missing file. [[file:ghost.ts]] [source]" } },
  { name: "invented symbol", expected: "unresolved", input: { kind: "wiki", ref: "f5", body: "See the missing symbol. [[symbol:nope]] [source]" } },
  { name: "bad range", expected: "unresolved", input: { kind: "wiki", ref: "f6", body: "Out of bounds range. [src/db.ts:1-999] [source]" } },
  { name: "uncited claim", expected: "unresolved", input: { kind: "wiki", ref: "f7", body: "A claim with no citation. [source]" } },
  { name: "inferred claim", expected: "inferred", input: { kind: "wiki", ref: "f8", body: "An inference about the design. [inferred]" } },
  { name: "mixed body", expected: "partially-supported", input: { kind: "wiki", ref: "f9", body: "Valid. [[file:src/db.ts]] [source]\n\nInvalid. [[file:nope.ts]] [source]" } },
];

test("evaluation fixtures: every expected status is classified correctly", async () => {
  let correct = 0;
  for (const fixture of fixtures) {
    const report = await verifyContent(fixture.input, evidence, { useModel: false, mode: "deep" });
    const matched = report.status === fixture.expected;
    if (matched) correct += 1;
    assert.equal(report.status, fixture.expected, `${fixture.name}: got ${report.status}`);
  }
  const accuracy = correct / fixtures.length;
  assert.equal(accuracy, 1);
  console.log(`verification eval: ${correct}/${fixtures.length} fixtures classified correctly (accuracy ${(accuracy * 100).toFixed(0)}%)`);
});

test("model verification budget caps how many claims one pass may check", async () => {
  let checked = 0;
  const many = Array.from({ length: 8 }, (_, index) => `Claim ${index} about the database. [[file:src/db.ts]] [source]`).join("\n\n");
  const report = await verifyContent(
    { kind: "wiki", ref: "root:many", body: many },
    evidence,
    {
      mode: "standard",
      modelVerifier: async (claims) => {
        checked = claims.length;
        return [];
      },
    },
  );
  assert.equal(checked, 4, "standard mode only sends 4 claims to the model");
  assert.equal(report.claims.length, 8);
});
