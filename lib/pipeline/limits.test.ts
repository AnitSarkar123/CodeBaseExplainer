import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { selectFiles } from "../parser/index.ts";
import { ANALYSIS_LIMITS, chooseAnalysisMode, limitsFor, limitsForEstimate } from "./limits.ts";

test("mode selection splits at the large-repo threshold", () => {
  assert.equal(chooseAnalysisMode(10 * 1024 * 1024), "standard");
  assert.equal(chooseAnalysisMode(500 * 1024 * 1024), "large");
  assert.equal(limitsForEstimate(null).mode, "standard");
  assert.equal(limitsForEstimate(200 * 1024 * 1024).mode, "large");
});

test("limits are bounded and environment-overridable", () => {
  const large = limitsFor("large");
  assert.ok(large.maxFiles <= 5_000);
  assert.ok(large.maxCandidateBytes <= 96 * 1024 * 1024);
  assert.ok(large.excludedDirs.includes("third_party"));
  assert.equal(limitsFor("standard").excludedDirs.length, 0);
  assert.ok(ANALYSIS_LIMITS.large.maxFiles < ANALYSIS_LIMITS.standard.maxFiles);

  process.env.ANALYSIS_MAX_FILES = "7";
  try {
    assert.equal(limitsFor("large").maxFiles, 7);
  } finally {
    delete process.env.ANALYSIS_MAX_FILES;
  }
});

test("bounded walking samples files and reports what it left out", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cartograph-limits-"));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "third_party", "lib"), { recursive: true });
    for (let i = 0; i < 12; i++) await writeFile(path.join(root, "src", `f${i}.ts`), `export const v${i} = ${i};\n`);
    await writeFile(path.join(root, "third_party", "lib", "vendored.ts"), "export const vendored = 1;\n");

    const selection = selectFiles(root, { mode: "large", maxFiles: 5, excludedDirs: ["third_party"] });
    assert.equal(selection.walk.candidates.length, 5);
    assert.equal(selection.walk.sampling.complete, false);
    assert.equal(selection.walk.sampling.mode, "large");
    assert.equal(selection.walk.sampling.omittedFiles, 7, "12 source files found, 5 kept, 7 omitted");
    assert.ok(selection.walk.excludedDirectories.some((dir) => dir.path === "third_party"));

    const full = selectFiles(root);
    assert.equal(full.walk.sampling.complete, true);
    assert.equal(full.walk.candidates.length, 13);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
