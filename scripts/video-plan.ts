#!/usr/bin/env node
/**
 * Build the local video artifacts for one stored Visual Learn lesson.
 *
 *   node --experimental-strip-types scripts/video-plan.ts --analysis=<uuid> [--lesson=<id>] [--mode=overview|walkthrough] [--format=landscape|portrait]
 *
 * Writes videos/<analysis>-<lesson>/script.md, subtitles.srt, subtitles.vtt,
 * plan.json and storyboard.html. Rendering the storyboard to an mp4, voicing
 * the narration and burning the subtitles are separate local steps; see
 * docs/planned/video.md. Nothing here runs in Vercel or a Supabase Edge Function.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildVideoPlan, type VideoFormat, type VideoMode } from "../lib/video/plan.ts";
import { toSrt, toVtt } from "../lib/video/subtitles.ts";
import { storyboardHtml } from "../lib/video/storyboard.ts";
import { sceneFromStoredLesson } from "../lib/lesson/adapt.ts";
import { readLessons } from "../lib/learn/store.ts";
import { createAdminSupabase } from "../lib/supabase/admin.ts";

function arg(name: string): string | null {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const analysisId = arg("analysis");
if (!analysisId) {
  console.error("usage: --analysis=<uuid> [--lesson=<id|index>] [--mode=overview|walkthrough] [--format=landscape|portrait]");
  process.exit(1);
}
const mode = (arg("mode") ?? "walkthrough") as VideoMode;
const format = (arg("format") ?? "landscape") as VideoFormat;
if (!["overview", "walkthrough"].includes(mode) || !["landscape", "portrait"].includes(format)) {
  console.error("--mode must be overview or walkthrough; --format must be landscape or portrait");
  process.exit(1);
}

const db = createAdminSupabase();
const lessons = await readLessons(db, analysisId);
if (lessons.length === 0) {
  console.error("no stored lessons for this analysis — generate the course first");
  process.exit(1);
}
const wanted = arg("lesson");
const picked = wanted
  ? (lessons.find((lesson) => lesson.id === wanted) ?? lessons[Number(wanted)])
  : lessons[0];
if (!picked) {
  console.error(`lesson not found: ${wanted}`);
  process.exit(1);
}

const scene = sceneFromStoredLesson(picked);
const plan = buildVideoPlan(scene, { mode, format });
const out = path.join("videos", `${analysisId.slice(0, 8)}-${scene.id}`);
await mkdir(out, { recursive: true });

const script = [
  `# ${plan.title}`,
  "",
  plan.summary,
  "",
  ...plan.segments.map((segment) => `## ${segment.start.toFixed(1)}s — ${segment.title}\n\n${segment.narration}\n`),
].join("\n");

await writeFile(path.join(out, "script.md"), script, "utf8");
await writeFile(path.join(out, "subtitles.srt"), toSrt(plan.cues), "utf8");
await writeFile(path.join(out, "subtitles.vtt"), toVtt(plan.cues), "utf8");
await writeFile(path.join(out, "plan.json"), JSON.stringify(plan, null, 2), "utf8");
await writeFile(path.join(out, "storyboard.html"), storyboardHtml(scene, plan), "utf8");

console.log(`wrote ${out}`);
console.log(`  segments ${plan.segments.length}, cues ${plan.cues.length}, ${plan.totalSeconds.toFixed(1)}s, ${plan.width}x${plan.height}@${plan.fps}`);
console.log("  next: docs/planned/video.md — record storyboard.html, voice the script, mux with ffmpeg");

const { spawnSync } = await import("node:child_process");
for (const tool of ["ffmpeg", "piper"]) {
  const found = spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0;
  console.log(`  ${tool}: ${found ? "found" : "not installed (optional, see docs/planned/video.md)"}`);
}
process.exit(0);
