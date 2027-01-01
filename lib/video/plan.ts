import { buildTimeline, frameAt } from "../lesson/engine.ts";
import type { LessonScene } from "../lesson/schema.ts";

// The video plan is derived, never authored: it reads one stored Visual Learn
// scene (already checked against the parsed repository) and turns its steps
// into timed narration segments and subtitle cues. Nothing here invents a
// symbol, a file or a connection — the on-screen set is exactly the scene's
// own active nodes and edges at that step.

export type VideoMode = "overview" | "walkthrough";
export type VideoFormat = "landscape" | "portrait";

export type SubtitleCue = { start: number; end: number; text: string };

export type PlanSegment = {
  stepIndex: number;
  stepId: string;
  title: string;
  narration: string;
  activeNodes: string[];
  activeEdges: string[];
  start: number;
  end: number;
};

export type VideoPlan = {
  lessonId: string;
  title: string;
  summary: string;
  mode: VideoMode;
  format: VideoFormat;
  width: number;
  height: number;
  fps: number;
  segments: PlanSegment[];
  cues: SubtitleCue[];
  totalSeconds: number;
  codePath: string | null;
};

export const VIDEO_SIZES: Record<VideoFormat, { width: number; height: number }> = {
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
};

/** Average speaking rate of the synthesised narration, in words per second. */
export const WORDS_PER_SECOND = 2.6;
const MIN_SEGMENT_SECONDS = 3;
const MAX_SUBTITLE_WORDS = 9;

function firstSentence(text: string): string {
  const trimmed = text.trim();
  const stop = /[.!?](\s|$)/.exec(trimmed);
  return stop ? trimmed.slice(0, stop.index + 1).trim() : trimmed;
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

function secondsFor(text: string): number {
  return Math.max(MIN_SEGMENT_SECONDS, Math.round((wordCount(text) / WORDS_PER_SECOND) * 10) / 10);
}

/** Split a narration line into subtitle chunks of at most maxWords words. */
export function subtitleChunks(text: string, maxWords = MAX_SUBTITLE_WORDS): string[] {
  const words = text.trim().split(/\s+/).filter((word) => word !== "");
  const chunks: string[] = [];
  for (let index = 0; index < words.length; index += maxWords) {
    chunks.push(words.slice(index, index + maxWords).join(" "));
  }
  return chunks.length > 0 ? chunks : [""];
}

function pickSteps(count: number, mode: VideoMode): number[] {
  if (mode === "walkthrough" || count <= 5) return Array.from({ length: count }, (_, index) => index);
  const picked: number[] = [];
  for (let slot = 0; slot < 5; slot++) {
    const index = Math.round((slot * (count - 1)) / 4);
    if (!picked.includes(index)) picked.push(index);
  }
  return picked;
}

export function buildVideoPlan(
  scene: LessonScene,
  options: { mode: VideoMode; format: VideoFormat },
): VideoPlan {
  const size = VIDEO_SIZES[options.format];
  const timeline = buildTimeline(scene);
  const stepIndexes = pickSteps(scene.steps.length, options.mode);

  const segments: PlanSegment[] = [];
  const cues: SubtitleCue[] = [];
  let cursor = 0;

  for (const stepIndex of stepIndexes) {
    const step = scene.steps[stepIndex];
    if (!step) continue;
    const spoken = step.insight && step.insight.trim() !== "" ? `${step.body.trim()} ${step.insight.trim()}` : step.body.trim();
    const narration = options.mode === "overview" ? firstSentence(spoken) : spoken;
    const frame = frameAt(scene, timeline.starts[stepIndex] ?? 0);
    const seconds = secondsFor(narration);
    const start = cursor;
    const end = Math.round((start + seconds) * 10) / 10;
    cursor = end;

    segments.push({
      stepIndex,
      stepId: step.id,
      title: step.title,
      narration,
      activeNodes: frame.activeNodes,
      activeEdges: frame.activeEdges,
      start,
      end,
    });

    const chunks = subtitleChunks(narration);
    const share = seconds / chunks.length;
    chunks.forEach((text, chunkIndex) => {
      const cueStart = Math.round((start + share * chunkIndex) * 100) / 100;
      const cueEnd = Math.round((start + share * (chunkIndex + 1)) * 100) / 100;
      cues.push({ start: cueStart, end: cueEnd, text });
    });
  }

  return {
    lessonId: scene.id,
    title: scene.title,
    summary: scene.summary,
    mode: options.mode,
    format: options.format,
    width: size.width,
    height: size.height,
    fps: 30,
    segments,
    cues,
    totalSeconds: segments.length > 0 ? segments[segments.length - 1].end : 0,
    codePath: scene.code?.path ?? null,
  };
}
