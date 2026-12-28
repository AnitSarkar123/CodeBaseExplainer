import assert from "node:assert/strict";
import test from "node:test";

import { describeFrame, formatValue, isTextEntry, nodeAriaLabel, shortcutFor } from "./a11y.ts";
import { frameAt } from "./engine.ts";
import { httpRequestLesson } from "./samples/http.ts";
import { placeNodes } from "./layout.ts";
import type { LessonScene } from "./schema.ts";

test("keyboard shortcuts map to playback and view commands", () => {
  assert.equal(shortcutFor("ArrowRight"), "next");
  assert.equal(shortcutFor("ArrowLeft"), "prev");
  assert.equal(shortcutFor(" "), "toggle-play");
  assert.equal(shortcutFor("R"), "replay");
  assert.equal(shortcutFor("f"), "fullscreen");
  assert.equal(shortcutFor("0"), "fit");
  assert.equal(shortcutFor("+"), "zoom-in");
  assert.equal(shortcutFor("/"), "search");
  assert.equal(shortcutFor("x"), null);
});

test("typing targets are ignored by global shortcuts", () => {
  assert.equal(isTextEntry({ tagName: "INPUT" }), true);
  assert.equal(isTextEntry({ tagName: "TEXTAREA" }), true);
  assert.equal(isTextEntry({ tagName: "BUTTON", isContentEditable: false }), false);
  assert.equal(isTextEntry({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTextEntry(null), false);
});

test("node aria labels describe component, state and activity", () => {
  const node = { id: "a", label: "API", component: "api" as const };
  assert.equal(nodeAriaLabel(node, false), "API, api");
  assert.equal(nodeAriaLabel(node, true, "busy"), "API, api, busy, active");
});

test("describeFrame summarises the frame for screen readers", () => {
  const names = new Map(httpRequestLesson.nodes.map((node) => [node.id, node.label]));
  const first = describeFrame(frameAt(httpRequestLesson, 0.6), names);
  assert.ok(first.startsWith("Step 1: The request leaves the browser"));
  assert.ok(first.includes("active: Browser"));
  const second = describeFrame(frameAt(httpRequestLesson, 1.7), names);
  assert.ok(second.includes("key ="));
  assert.ok(second.includes("has a checkpoint question") === false);
});

test("formatValue prints scalars plainly and objects as JSON", () => {
  assert.equal(formatValue("hello"), "hello");
  assert.equal(formatValue([1, 2]), "[1,2]");
  assert.equal(formatValue(null), "null");
});

test("placeNodes is deterministic and honours layout hints", () => {
  const lesson: LessonScene = {
    version: 1,
    id: "l",
    title: "t",
    module: "m",
    summary: "s",
    groups: [],
    nodes: [
      { id: "a", label: "A", component: "server", layout: { column: 2, row: 1 } },
      { id: "b", label: "B", component: "database" },
      { id: "c", label: "C", component: "cache" },
    ],
    edges: [
      { id: "e1", from: "a", to: "b" },
      { id: "e2", from: "b", to: "c" },
    ],
    steps: [{ id: "s", title: "t", body: "b", actions: [] }],
  };
  const first = placeNodes(lesson.nodes, lesson.edges);
  const second = placeNodes(lesson.nodes, lesson.edges);
  assert.deepEqual(first, second);
  assert.equal(first[0].x, 2 * 2.3);
  assert.equal(first[0].y, 1 * 2.1);
  const b = first.find((node) => node.id === "b");
  const c = first.find((node) => node.id === "c");
  assert.ok(b && c && c.x > b.x, "the layered layout moves downstream nodes to the right");
  assert.ok(c.x > first[0].x, "c follows b, which follows the hinted column 2");
});
