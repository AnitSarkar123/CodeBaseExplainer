import assert from "node:assert/strict";
import test from "node:test";

import { simFrameToSceneFrame } from "./frame.ts";
import { coerceInputs, runSimulation } from "./run.ts";
import { TEMPLATES, TEMPLATE_INPUTS } from "./templates/index.ts";
import { SIM_TEMPLATES, type SimulationSpec, type SimTemplateId } from "./schema.ts";
import { validateSimulation } from "./validate.ts";
import type { LessonScene } from "../lesson/schema.ts";

function spec(template: SimTemplateId, overrides: Partial<SimulationSpec> = {}): SimulationSpec {
  return {
    version: 1,
    template,
    title: template,
    provenance: "illustrative",
    inputs: TEMPLATE_INPUTS[template].map((input) => ({ ...input })),
    ...overrides,
  };
}

function defaults(template: SimTemplateId): Record<string, number | string | boolean> {
  const values: Record<string, number | string | boolean> = {};
  for (const input of TEMPLATE_INPUTS[template]) values[input.id] = input.default;
  return values;
}

test("every template runs deterministically with its default inputs", () => {
  for (const template of SIM_TEMPLATES) {
    const first = runSimulation(spec(template), defaults(template));
    assert.equal(first.error, null, `${template}: ${first.error ?? ""}`);
    assert.ok(first.frames.length > 0, `${template} should produce frames`);
    assert.ok(typeof first.output === "string");
    const second = runSimulation(spec(template), defaults(template));
    assert.deepEqual(second.frames, first.frames, `${template} must be deterministic`);
    assert.equal(second.output, first.output);
  }
});

test("changing an input synchronises the trace, variables and final output", () => {
  const lesson = spec("array-search");
  const found = runSimulation(lesson, { target: 19 });
  const missing = runSimulation(lesson, { target: 20 });
  assert.match(found.frames[found.frames.length - 1].output ?? "", /found at index 4/);
  assert.match(missing.frames[missing.frames.length - 1].output ?? "", /not in the array/);
  assert.ok(found.frames.some((frame) => frame.variables?.some((variable) => variable.name === "target" && variable.value === 19)));
  assert.ok(found.frames.length > 1, "the trace changes with the input, not just the output");

  const linear = runSimulation(spec("array-search"), { target: 23, variant: "linear" });
  const binary = runSimulation(spec("array-search"), { target: 23, variant: "binary" });
  assert.ok(linear.frames.length !== binary.frames.length, "switching the algorithm produces a different trace");
  assert.match(binary.output, /found at index 5/);

  assert.equal(runSimulation(spec("recursion"), { n: 4 }).output, "4! = 24");
  assert.equal(runSimulation(spec("sort"), { array: "9, 3, 1" }).output, "[1, 3, 9]");
  assert.equal(runSimulation(spec("expression"), { expression: "2 + 3 * 4" }).output, "14");
  assert.equal(runSimulation(spec("swap-vars"), { a: 1, b: 2 }).output, "a = 2, b = 1");
});

test("systems templates branch on their inputs", () => {
  const api = spec("api-flow");
  assert.equal(runSimulation(api, { endpoint: "GET /items", cache: true }).output, "200 OK (from cache)");
  assert.equal(runSimulation(api, { endpoint: "GET /items", cache: false }).output, "200 OK (from database)");
  assert.equal(runSimulation(api, { endpoint: "GET /admin", auth: false }).output, "401 Unauthorized");
  assert.match(runSimulation(api, { endpoint: "GET /admin", auth: true, cache: true }).output, /200/);

  const tx = spec("db-transaction");
  assert.match(runSimulation(tx, { balance: 100, amount: 40 }).output, /Committed/);
  assert.match(runSimulation(tx, { balance: 100, amount: 200 }).output, /Rolled back/);

  const queue = spec("queue-process");
  assert.match(runSimulation(queue, { jobs: 2, failJob: 0, maxAttempts: 2 }).output, /2 completed, 0 dead-lettered/);
  assert.match(runSimulation(queue, { jobs: 3, failJob: 2, maxAttempts: 2 }).output, /dead-lettered/);

  const chain = spec("async-chain");
  assert.equal(runSimulation(chain, { failAt: "none" }).output, "ok");
  assert.match(runSimulation(chain, { failAt: "parse" }).output, /error: parse\(\) failed/);
});

test("math templates reflect input changes in their calculations", () => {
  const multiply = spec("matrix-multiply");
  assert.equal(runSimulation(multiply, { a: 1, b: 0, c: 0, d: 1, e: 5, f: 6, g: 7, h: 8 }).output, "[[5, 6], [7, 8]]");

  const softmax = spec("softmax");
  const cold = runSimulation(softmax, { temperature: 0.2, z1: 2, z2: 1, z3: 0.1 });
  const warm = runSimulation(softmax, { temperature: 3, z1: 2, z2: 1, z3: 0.1 });
  const topProbability = (result: ReturnType<typeof runSimulation>): number => {
    const object = result.frames[result.frames.length - 1].object;
    const first = object?.fields.find((field) => field.name === "class 1");
    return typeof first?.value === "number" ? first.value : 0;
  };
  assert.ok(topProbability(cold) > topProbability(warm), "lower temperature sharpens the distribution");

  const gd = spec("gradient-descent");
  const oneStep = runSimulation(gd, { steps: 1 });
  const manySteps = runSimulation(gd, { steps: 12 });
  const weight = (result: ReturnType<typeof runSimulation>): number => {
    const last = result.frames[result.frames.length - 1];
    const variable = last.variables?.find((entry) => entry.name === "w");
    return typeof variable?.value === "number" ? variable.value : 0;
  };
  assert.ok(Math.abs(weight(manySteps) - 2) < Math.abs(weight(oneStep) - 2), "more steps get closer to the true weight");
});

test("invalid and edge-case inputs return an error frame instead of throwing", () => {
  const cases: Array<[SimTemplateId, Record<string, string | number | boolean>, Partial<SimulationSpec>?]> = [
    ["expression", { expression: "2 +" }],
    ["expression", { expression: "2 / 0" }],
    ["expression", { expression: "2 + x" }],
    ["sort", { array: "3, a" }],
    ["sort", { array: "" }],
    ["array-search", { target: 19, variant: "linear" }, { params: { array: [] } }],
    ["array-search", { target: 19, variant: "binary" }, { params: { array: [5, 3, 1] } }],
  ];
  for (const [template, inputs, overrides] of cases) {
    const result = runSimulation(spec(template, overrides), inputs);
    assert.ok(result.error, `${template} ${JSON.stringify(inputs)} should error`);
    assert.equal(result.frames.length, 1);
    assert.equal(result.frames[0].error, result.error);
  }
});

test("select inputs fall back to their default when given an unknown option", () => {
  assert.equal(runSimulation(spec("graph-bfs"), { start: "Z" }).output.startsWith("A"), true);
  assert.equal(runSimulation(spec("async-chain"), { failAt: "bogus" }).output, "ok");
});

test("an unknown template is rejected without throwing", () => {
  const broken = { ...spec("array-search"), template: "nope" as never };
  const result = runSimulation(broken, {});
  assert.match(result.error ?? "", /Unknown simulation template/);
  assert.equal(result.frames.length, 1);
});

test("input coercion clamps numbers, selects and text", () => {
  const inputs = TEMPLATE_INPUTS["api-flow"];
  const coerced = coerceInputs(inputs, { endpoint: "nope", auth: true });
  assert.equal(coerced.endpoint, "GET /items", "invalid select falls back to the default");
  assert.equal(coerced.auth, true);

  const numeric = coerceInputs(TEMPLATE_INPUTS.softmax, { temperature: 999, z1: "abc" as never });
  assert.equal(numeric.temperature, 3, "numbers clamp to their max");
  assert.equal(numeric.z1, 2, "non-numeric values fall back to the default");

  const text = coerceInputs(TEMPLATE_INPUTS.sort, { array: "1".repeat(500) });
  assert.equal(String(text.array).length, 200, "text inputs are bounded");
});

test("spec validation catches malformed simulations and dangling bindings", () => {
  const valid = spec("array-search", { bind: { array: "arrayNode" } });
  assert.deepEqual(validateSimulation(valid, new Set(["arrayNode"]), new Set()), []);

  const broken = {
    version: 9,
    template: "nope",
    title: "",
    provenance: "wild",
    inputs: [
      { id: "n", label: "N", kind: "number", default: 1, min: 5, max: 1 },
      { id: "n", label: "dup", kind: "select", default: "z", options: [] },
      { id: "x", label: "X", kind: "toggle", default: "yes" },
    ],
    bind: { ghost: "missing" },
  };
  const issues = validateSimulation(broken, new Set(["arrayNode"]), new Set());
  const paths = issues.map((issue) => issue.path);
  assert.ok(paths.includes("$.version"));
  assert.ok(paths.includes("$.template"));
  assert.ok(paths.includes("$.inputs[0]"));
  assert.ok(paths.includes("$.inputs[1].id"));
  assert.ok(paths.includes("$.inputs[1].options"));
  assert.ok(paths.includes("$.inputs[2].default"));
  assert.ok(paths.includes("$.bind.ghost"));
});

test("simulation frames convert to scene frames with roles mapped through bind", () => {
  const lesson: LessonScene = {
    version: 1,
    id: "sim-lesson",
    title: "Sim",
    module: "Simulations",
    summary: "s",
    groups: [],
    nodes: [
      { id: "arrayNode", label: "array", component: "array", data: { items: [1, 2, 3] } },
      { id: "fnNode", label: "search()", component: "function" },
    ],
    edges: [],
    steps: [{ id: "s", title: "t", body: "b", actions: [] }],
    code: { path: "search.py", language: "python", source: "line1\nline2" },
  };
  const simSpec = spec("array-search", { bind: { array: "arrayNode" } });
  const result = runSimulation(simSpec, { target: 3 });
  const frame = simFrameToSceneFrame(lesson, simSpec, result.frames[1], 1);
  assert.equal(frame.stepIndex, 1);
  assert.equal(frame.step.title, result.frames[1].title);
  assert.ok(frame.activeNodes.includes("arrayNode"), "the role name resolves to the scene node id");
  assert.ok(frame.variables.length > 0);
  assert.equal(frame.complexity, 99);
});

test("templates register exactly the schema template ids", () => {
  assert.deepEqual(Object.keys(TEMPLATES).sort(), [...SIM_TEMPLATES].sort());
  assert.deepEqual(Object.keys(TEMPLATE_INPUTS).sort(), [...SIM_TEMPLATES].sort());
});
