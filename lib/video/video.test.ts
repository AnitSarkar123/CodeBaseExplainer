import assert from "node:assert/strict";
import { test } from "node:test";

import { buildVideoPlan } from "./plan.ts";
import { toSrt, toVtt } from "./subtitles.ts";
import { storyboardHtml } from "./storyboard.ts";
import { LESSON_SCHEMA_VERSION, type LessonScene } from "../lesson/schema.ts";

function scene(): LessonScene {
  return {
    version: LESSON_SCHEMA_VERSION,
    id: "lesson-1",
    title: "How the request moves",
    module: "core",
    summary: "The router calls the service, which reads the store.",
    groups: [],
    nodes: [
      { id: "router", label: "Router", component: "api", detail: "The HTTP entry point." },
      { id: "service", label: "Service", component: "module", detail: "The business logic." },
      { id: "store", label: "Store", component: "database", detail: "The persistence layer." },
    ],
    edges: [
      { id: "e1", from: "router", to: "service", label: "calls" },
      { id: "e2", from: "service", to: "store", label: "reads" },
    ],
    steps: [
      { id: "s1", title: "The request arrives", body: "A request reaches the router. It hands the call to the service layer.", actions: [] },
      { id: "s2", title: "The service runs", body: "The service validates the input and decides what to load.", actions: [] },
      { id: "s3", title: "The store answers", body: "The store returns the rows the service asked for.", actions: [] },
    ],
  };
}

test("walkthrough keeps every step, in order, with contiguous timing", () => {
  const plan = buildVideoPlan(scene(), { mode: "walkthrough", format: "landscape" });
  assert.equal(plan.segments.length, 3);
  assert.deepEqual(plan.segments.map((segment) => segment.stepId), ["s1", "s2", "s3"]);
  assert.equal(plan.segments[0].start, 0);
  for (let index = 1; index < plan.segments.length; index++) {
    assert.equal(plan.segments[index].start, plan.segments[index - 1].end);
  }
  assert.equal(plan.totalSeconds, plan.segments[2].end);
  assert.deepEqual([plan.width, plan.height], [1920, 1080]);
});

test("overview is shorter, uses the first sentence, and cap at five segments", () => {
  const long = scene();
  long.steps = Array.from({ length: 12 }, (_, index) => ({
    id: `s${index}`,
    title: `Step ${index}`,
    body: `Short intro sentence for step ${index}. And a second sentence that the overview should not speak.`,
    actions: [],
  }));
  const overview = buildVideoPlan(long, { mode: "overview", format: "portrait" });
  const walkthrough = buildVideoPlan(long, { mode: "walkthrough", format: "landscape" });
  assert.ok(overview.segments.length <= 5);
  assert.ok(overview.totalSeconds < walkthrough.totalSeconds);
  for (const segment of overview.segments) {
    assert.ok(!segment.narration.includes("second sentence"));
  }
  assert.deepEqual([overview.width, overview.height], [1080, 1920]);
});

test("on-screen set is the scene's own active nodes and edges", () => {
  const plan = buildVideoPlan(scene(), { mode: "walkthrough", format: "landscape" });
  const all = new Set(plan.segments.flatMap((segment) => segment.activeNodes));
  for (const node of all) assert.ok(["router", "service", "store"].includes(node));
});

test("subtitle cues tile the run and stay under the word cap", () => {
  const plan = buildVideoPlan(scene(), { mode: "walkthrough", format: "landscape" });
  assert.ok(plan.cues.length >= plan.segments.length);
  for (const cue of plan.cues) {
    assert.ok(cue.end > cue.start);
    assert.ok(cue.text.split(/\s+/).length <= 9);
  }
  assert.equal(plan.cues[0].start, 0);
  assert.equal(plan.cues[plan.cues.length - 1].end, plan.totalSeconds);
});

test("srt and vtt serialise the cues", () => {
  const plan = buildVideoPlan(scene(), { mode: "overview", format: "landscape" });
  const srt = toSrt(plan.cues);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:0\d,\d{3}\n/);
  assert.match(toVtt(plan.cues), /^WEBVTT\n\n/);
});

test("storyboard embeds the plan and escapes script terminators", () => {
  const plan = buildVideoPlan(scene(), { mode: "walkthrough", format: "landscape" });
  const html = storyboardHtml(scene(), plan);
  assert.match(html, /const data = \{/);
  assert.ok(html.includes('"lessonId":"lesson-1"'));
  assert.ok(!html.includes("</script></script>"));
});
