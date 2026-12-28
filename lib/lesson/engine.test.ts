import assert from "node:assert/strict";
import test from "node:test";

import { buildTimeline, frameAt, interpolate, isNodeVisible, positionAt, totalDuration } from "./engine.ts";
import { httpRequestLesson } from "./samples/http.ts";
import { recursionLesson } from "./samples/recursion.ts";
import type { LessonScene } from "./schema.ts";

function scene(steps: LessonScene["steps"], edges: LessonScene["edges"] = [{ id: "e1", from: "a", to: "b" }, { id: "e2", from: "b", to: "a", branch: "true" }, { id: "e3", from: "b", to: "a", branch: "false" }]): LessonScene {
  return {
    version: 1,
    id: "test",
    title: "Test",
    module: "Tests",
    summary: "Test scene",
    groups: [],
    nodes: [
      { id: "a", label: "A", component: "server" },
      { id: "b", label: "B", component: "database" },
    ],
    edges,
    steps,
  };
}

test("buildTimeline sums explicit and default step durations", () => {
  const lesson = scene([
    { id: "s1", title: "One", body: "b", actions: [] },
    { id: "s2", title: "Two", body: "b", duration: 2, actions: [] },
  ]);
  const timeline = buildTimeline(lesson);
  assert.deepEqual(timeline.starts, [0, 1]);
  assert.deepEqual(timeline.durations, [1, 2]);
  assert.equal(timeline.total, 3);
});

test("positionAt clamps before the start and at the end", () => {
  const lesson = scene([
    { id: "s1", title: "One", body: "b", actions: [] },
    { id: "s2", title: "Two", body: "b", actions: [] },
  ]);
  const timeline = buildTimeline(lesson);
  assert.deepEqual(positionAt(timeline, -5), { index: 0, phase: 0 });
  assert.deepEqual(positionAt(timeline, 0.5), { index: 0, phase: 0.5 });
  assert.deepEqual(positionAt(timeline, 1.25), { index: 1, phase: 0.25 });
  assert.deepEqual(positionAt(timeline, 99), { index: 1, phase: 1 });
});

test("frames are deterministic for the same time", () => {
  const at = (time: number) => JSON.stringify(frameAt(httpRequestLesson, time));
  assert.equal(at(1.37), at(1.37));
  assert.notEqual(at(1.37), at(2.1));
});

test("highlight windows turn a node on and off on schedule", () => {
  const lesson = scene([
    { id: "s1", title: "One", body: "b", actions: [{ kind: "highlight", at: 0.25, duration: 0.25, nodes: ["a"] }] },
  ]);
  assert.deepEqual(frameAt(lesson, 0.2).activeNodes, []);
  assert.deepEqual(frameAt(lesson, 0.3).activeNodes, ["a"]);
  assert.deepEqual(frameAt(lesson, 0.6).activeNodes, []);
});

test("flows place packets analytically and support parallel and sequential timing", () => {
  const parallel = scene([
    {
      id: "s1",
      title: "One",
      body: "b",
      actions: [
        { kind: "flow", at: 0, duration: 1, edges: ["e1"], packets: 2 },
        { kind: "flow", at: 0, duration: 1, edges: ["e1"], packets: 4 },
      ],
    },
  ]);
  const atStart = frameAt(parallel, 0);
  assert.equal(atStart.flows.length, 2);
  assert.deepEqual(atStart.flows[0].packets, [0, 0.5]);
  assert.deepEqual(atStart.flows[1].packets, [0, 0.25, 0.5, 0.75]);

  const sequential = scene([
    {
      id: "s1",
      title: "One",
      body: "b",
      actions: [
        { kind: "flow", at: 0.2, duration: 0.2, edges: ["e1"], packets: 1 },
        { kind: "flow", at: 0.6, duration: 0.2, edges: ["e1"], packets: 1 },
      ],
    },
  ]);
  assert.equal(frameAt(sequential, 0.3).flows.length, 1);
  assert.equal(frameAt(sequential, 0.5).flows.length, 0);
  assert.equal(frameAt(sequential, 0.7).flows.length, 1);
});

test("reduced motion freezes packet positions", () => {
  const lesson = scene([
    { id: "s1", title: "One", body: "b", actions: [{ kind: "flow", at: 0, duration: 1, edges: ["e1"], packets: 4 }] },
  ]);
  const atZero = frameAt(lesson, 0.1, { reducedMotion: true });
  const atHalf = frameAt(lesson, 0.5, { reducedMotion: true });
  assert.deepEqual(atZero.flows[0].packets, [0.6]);
  assert.deepEqual(atHalf.flows[0].packets, [0.6]);
});

test("conditional branches select the matching edge", () => {
  const lesson = scene([
    {
      id: "s1",
      title: "One",
      body: "b",
      actions: [
        { kind: "branch", at: 0.1, condition: "ok", taken: true },
        { kind: "branch", at: 0.6, condition: "ok", taken: false },
      ],
    },
  ]);
  assert.ok(frameAt(lesson, 0.2).activeEdges.includes("e2"));
  assert.ok(!frameAt(lesson, 0.2).activeEdges.includes("e3"));
  assert.ok(frameAt(lesson, 0.7).activeEdges.includes("e3"));
  assert.ok(!frameAt(lesson, 0.7).activeEdges.includes("e2"));
  assert.deepEqual(frameAt(lesson, 0.7).branch, { condition: "ok", taken: false });
});

test("variables and the call stack persist across steps while step panels reset", () => {
  const lesson = scene([
    {
      id: "s1",
      title: "One",
      body: "b",
      actions: [
        { kind: "variable", at: 0.2, name: "n", value: 3 },
        { kind: "stack", at: 0.3, op: "push", frame: { name: "fact", args: [3] } },
        { kind: "object", at: 0.4, title: "obj", fields: [{ name: "x", value: 1 }] },
      ],
    },
    {
      id: "s2",
      title: "Two",
      body: "b",
      actions: [{ kind: "stack", at: 0.2, op: "pop" }],
    },
  ]);

  const inStepOne = frameAt(lesson, 0.5);
  assert.deepEqual(inStepOne.variables, [{ name: "n", value: 3 }]);
  assert.equal(inStepOne.stack.length, 1);
  assert.equal(inStepOne.object?.title, "obj");

  const inStepTwo = frameAt(lesson, 1.5);
  assert.deepEqual(inStepTwo.variables, [{ name: "n", value: 3 }]);
  assert.equal(inStepTwo.stack.length, 0);
  assert.equal(inStepTwo.object, null);
});

test("loop, transform, notes and source events update on schedule", () => {
  const lesson = scene([
    {
      id: "s1",
      title: "One",
      body: "b",
      actions: [
        { kind: "loop", at: 0.1, iteration: 2, of: 4, label: "visit" },
        { kind: "transform", at: 0.2, description: "double", input: 2, output: 4 },
        { kind: "text", at: 0.3, text: "first note" },
        { kind: "text", at: 0.6, text: "second note" },
        { kind: "source", at: 0.5, path: "a.ts", lines: [4, 6] },
      ],
    },
  ]);
  const early = frameAt(lesson, 0.35);
  assert.deepEqual(early.loop, { iteration: 2, of: 4, label: "visit" });
  assert.deepEqual(early.transform, { description: "double", input: 2, output: 4 });
  assert.deepEqual(early.notes, ["first note"]);
  assert.equal(early.source, null);

  const late = frameAt(lesson, 0.7);
  assert.deepEqual(late.notes, ["first note", "second note"]);
  assert.deepEqual(late.source, { path: "a.ts", lines: [4, 6] });
});

test("seeking cancels an active flow and clamps out-of-range times", () => {
  const lesson = scene([
    { id: "s1", title: "One", body: "b", actions: [{ kind: "flow", at: 0.1, duration: 0.3, edges: ["e1"] }] },
    { id: "s2", title: "Two", body: "b", actions: [] },
  ]);
  assert.equal(frameAt(lesson, 0.2).flows.length, 1);
  assert.equal(frameAt(lesson, 0.8).flows.length, 0);
  assert.equal(frameAt(lesson, 0.2).activeEdges.length, 1);

  assert.deepEqual(
    { stepIndex: frameAt(lesson, -4).stepIndex, phase: frameAt(lesson, -4).phase, time: frameAt(lesson, -4).time },
    { stepIndex: 0, phase: 0, time: 0 },
  );
  const end = frameAt(lesson, 99);
  assert.equal(end.stepIndex, 1);
  assert.equal(end.phase, 1);
  assert.equal(end.time, totalDuration(lesson));
});

test("progressive complexity hides nodes above the frame level", () => {
  const lesson = scene([
    { id: "s1", title: "One", body: "b", actions: [] },
    { id: "s2", title: "Two", body: "b", actions: [] },
  ]);
  lesson.nodes = [
    { id: "a", label: "A", component: "server", complexity: 1 },
    { id: "b", label: "B", component: "database", complexity: 2 },
  ];
  const first = frameAt(lesson, 0.1);
  assert.equal(isNodeVisible(lesson.nodes[0], first), true);
  assert.equal(isNodeVisible(lesson.nodes[1], first), false);
  const second = frameAt(lesson, 1.1);
  assert.equal(second.complexity, 2);
  assert.equal(isNodeVisible(lesson.nodes[1], second), true);
});

test("interpolate fills parameter templates without evaluating code", () => {
  assert.equal(interpolate("T = {{temperature}}, keep {{missing}}", { temperature: 1.5 }), "T = 1.5, keep {{missing}}");
  assert.equal(interpolate("{{7*7}}", { "7*7": 49 }), "{{7*7}}");
});

test("recursion sample pushes and unwinds the call stack", () => {
  const timeline = buildTimeline(recursionLesson);
  const early = frameAt(recursionLesson, timeline.starts[1]);
  assert.equal(early.stack.length, 1);
  assert.deepEqual(early.stack[0].args, [3]);
  const end = frameAt(recursionLesson, timeline.total);
  assert.equal(end.stack.length, 0);
  assert.ok(end.variables.some((entry) => entry.name === "return" && entry.value === 6));
});
