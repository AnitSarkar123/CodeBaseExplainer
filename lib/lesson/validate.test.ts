import assert from "node:assert/strict";
import test from "node:test";

import { SAMPLE_LESSONS } from "./samples/index.ts";
import type { LessonScene } from "./schema.ts";
import { LessonValidationError, assertValidLesson, validateLesson } from "./validate.ts";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const base = (): LessonScene => clone(SAMPLE_LESSONS[0]);

test("every sample scene validates against the v1 schema", () => {
  for (const lesson of SAMPLE_LESSONS) {
    const result = validateLesson(lesson);
    assert.equal(result.ok, true, `${lesson.id}: ${result.ok ? "" : JSON.stringify(result.errors)}`);
  }
});

test("assertValidLesson throws with the collected errors", () => {
  const broken = base();
  (broken as { version: number }).version = 99;
  assert.throws(
    () => assertValidLesson(broken),
    (error: unknown) => error instanceof LessonValidationError && error.errors[0]?.path === "$.version",
  );
});

test("rejects a lesson that is not an object", () => {
  const result = validateLesson("not a lesson");
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.errors[0].path, "$");
});

test("rejects an unsupported schema version before anything else", () => {
  const broken = base();
  (broken as { version: number }).version = 2;
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  assert.deepEqual(!result.ok && result.errors.map((error) => error.path), ["$.version"]);
});

test("rejects an unknown component kind and a duplicate node id", () => {
  const broken = base();
  broken.nodes[0].component = "spaceship" as never;
  broken.nodes.push({ ...broken.nodes[0] });
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  if (result.ok) return;
  const paths = result.errors.map((error) => error.path);
  assert.ok(paths.includes("$.nodes[0].component"));
  assert.ok(paths.includes("$.nodes[4].id"));
});

test("rejects an edge that points at a missing node", () => {
  const broken = base();
  broken.edges[0].to = "ghost";
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.errors.some((error) => error.path === "$.edges[0].to"));
});

test("rejects actions that reference unknown nodes, edges or bad times", () => {
  const broken = base();
  broken.steps[0].actions = [
    { kind: "highlight", at: 1.5, nodes: ["ghost"] },
    { kind: "flow", at: 0, duration: 0, edges: ["missing-edge"] },
    { kind: "branch", at: 0.2, condition: "ok", taken: "yes" as never },
  ];
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  if (result.ok) return;
  const paths = result.errors.map((error) => error.path);
  assert.ok(paths.includes("$.steps[0].actions[0].at"));
  assert.ok(paths.includes("$.steps[0].actions[0].nodes"));
  assert.ok(paths.includes("$.steps[0].actions[1].duration"));
  assert.ok(paths.includes("$.steps[0].actions[1].edges"));
  assert.ok(paths.includes("$.steps[0].actions[2].taken"));
});

test("rejects an assessment whose correct answer is out of range", () => {
  const broken = base();
  const step = broken.steps[broken.steps.length - 1];
  if (!step.assessment) throw new Error("sample is expected to carry an assessment");
  step.assessment.correct = 9;
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.errors.some((error) => error.path.endsWith("assessment.correct")));
});

test("rejects malformed structured data and unknown groups", () => {
  const broken = base();
  broken.nodes[0].data = { items: [Number.NaN as never] };
  broken.nodes[1].group = "nope";
  broken.groups.push({ id: "g", label: "G", parent: "nope" });
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  if (result.ok) return;
  const paths = result.errors.map((error) => error.path);
  assert.ok(paths.includes("$.nodes[0].data"));
  assert.ok(paths.includes("$.nodes[1].group"));
  assert.ok(paths.includes("$.groups[0].parent"));
});

test("rejects bad parameters and simulation settings", () => {
  const broken = base();
  broken.parameters = [
    { id: "t", label: "T", value: 1, min: 2, max: 1 },
    { id: "t", label: "T again", value: 1 },
  ];
  broken.simulation = {
    version: 1,
    template: "nope" as never,
    title: "",
    provenance: "illustrative",
    inputs: [{ id: "x", label: "X", kind: "select", default: "a", options: [] }],
    bind: { ghost: "missing-node" },
  };
  const result = validateLesson(broken);
  assert.equal(result.ok, false);
  if (result.ok) return;
  const paths = result.errors.map((error) => error.path);
  assert.ok(paths.includes("$.parameters[0]"));
  assert.ok(paths.includes("$.parameters[1].id"));
  assert.ok(paths.includes("$.simulation.template"));
  assert.ok(paths.includes("$.simulation.inputs[0].options"));
  assert.ok(paths.includes("$.simulation.bind.ghost"));
});
