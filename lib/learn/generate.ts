import type { Db } from "../agent/context.ts";
import { getAiClient } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import { sourceAtCommit } from "../retrieval/source.ts";
import { countImports, fileSet, loadLearnEvidence } from "./evidence.ts";
import { layoutNodes } from "./layout.ts";
import { LEARN_SCHEMA, LEARN_SYSTEM, learnMessage } from "./prompt.ts";
import { replaceLessons } from "./store.ts";
import { LEARN_NODE_KINDS, type LearnEdge, type LearnLesson, type LearnNodeKind, type LearnStep } from "./types.ts";

// Visual Learn generation for one analysis. The model is shown the stored
// parse summary and returns lessons as a small graph; every node, edge and
// symbol is checked against that same stored data before anything is saved.
// Code snippets are fetched from the analyzed commit and hash-verified.

const MAX_LESSONS = 8;
const MAX_CODE_LINES = 1200;
const MAX_TOKENS = 16_000;
const FALLBACK_LINES = 45;

type RawNode = { id: string; label: string; kind: string; paths: string[]; detail: string };
type RawEdge = { id: string; from: string; to: string; label: string };
type RawStep = { title: string; body: string; insight: string; nodes: string[]; edges: string[]; symbol: string };
type RawLesson = {
  title: string;
  module: string;
  summary: string;
  minutes: number;
  codeFile: string;
  nodes: RawNode[];
  edges: RawEdge[];
  steps: RawStep[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function records(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Read the model's JSON without trusting it. Malformed lessons are dropped. */
export function readRawLessons(parsed: unknown): RawLesson[] {
  if (!isRecord(parsed) || !Array.isArray(parsed.lessons)) {
    throw new Error("the lesson output has no lessons array");
  }
  const lessons: RawLesson[] = [];
  for (const entry of records(parsed.lessons)) {
    const title = text(entry.title);
    const group = text(entry.module);
    const summary = text(entry.summary);
    const codeFile = text(entry.codeFile);
    if (title === "" || group === "" || summary === "" || codeFile === "") continue;
    const minutes = typeof entry.minutes === "number" && Number.isFinite(entry.minutes) ? Math.min(30, Math.max(1, Math.round(entry.minutes))) : 4;
    lessons.push({
      title,
      module: group,
      summary,
      minutes,
      codeFile,
      nodes: records(entry.nodes).map((node) => ({
        id: text(node.id),
        label: text(node.label),
        kind: text(node.kind),
        paths: stringList(node.paths),
        detail: text(node.detail),
      })),
      edges: records(entry.edges).map((edge) => ({
        id: text(edge.id),
        from: text(edge.from),
        to: text(edge.to),
        label: text(edge.label),
      })),
      steps: records(entry.steps).map((step) => ({
        title: text(step.title),
        body: text(step.body),
        insight: text(step.insight),
        nodes: stringList(step.nodes),
        edges: stringList(step.edges),
        symbol: text(step.symbol),
      })),
    });
  }
  return lessons;
}

function languageOf(path: string): string {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  switch (extension) {
    case "py":
      return "python";
    case "ts":
    case "tsx":
      return "ts";
    case "js":
    case "jsx":
      return "js";
    case "json":
      return "json";
    case "md":
      return "md";
    default:
      return "text";
  }
}

type LineRange = { start: number; end: number };

function readRange(value: unknown): LineRange | null {
  if (!isRecord(value)) return null;
  const start = typeof value.start === "number" ? value.start : null;
  const end = typeof value.end === "number" ? value.end : null;
  if (start === null || end === null || start < 1 || end < start) return null;
  return { start, end };
}

function slugify(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug === "" ? "lesson" : slug.slice(0, 48);
}

export type GeneratedLessons = { stored: number; droppedEdges: number; model: string };

export async function generateLessons(db: Db, analysisId: string, signal?: AbortSignal): Promise<GeneratedLessons> {
  getAiClient();
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const model = getActiveProvider(config).lessonModel;

  const { structure, evidence } = await loadLearnEvidence(db, analysisId);
  const client = getAiClient();
  const response = await client.complete({
    model,
    messages: [
      { role: "system", content: LEARN_SYSTEM },
      { role: "user", content: learnMessage(evidence) },
    ],
    responseFormat: { type: "json_schema", json_schema: LEARN_SCHEMA },
    maxTokens: MAX_TOKENS,
  });
  const content = response.choices[0]?.message.content?.trim() ?? "";
  if (content === "") throw new Error(`${model} returned no lessons`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`the lesson output was not JSON: ${content.slice(0, 200)}`);
  }

  const allowedPrefixes = new Set(evidence.components);
  const hotspotPaths = new Set(evidence.hotspots.map((file) => file.path));
  const lessons: LearnLesson[] = [];
  const usedIds = new Set<string>();
  let droppedEdges = 0;

  for (const raw of readRawLessons(parsed).slice(0, MAX_LESSONS)) {
    if (!hotspotPaths.has(raw.codeFile)) continue;

    const keptNodes: Array<{ id: string; label: string; kind: LearnNodeKind; detail: string; files: Set<string> }> = [];
    for (const node of raw.nodes) {
      const paths = node.paths.filter((path) => allowedPrefixes.has(path));
      const files = fileSet(paths, structure.files);
      if (node.id === "" || node.label === "" || files.size === 0) continue;
      if (keptNodes.some((existing) => existing.id === node.id)) continue;
      const kind = (LEARN_NODE_KINDS as readonly string[]).includes(node.kind) ? (node.kind as LearnNodeKind) : "source";
      keptNodes.push({ id: node.id, label: node.label.slice(0, 60), kind, detail: node.detail, files });
    }
    if (keptNodes.length < 2) continue;

    const nodeById = new Map(keptNodes.map((node) => [node.id, node]));
    const keptEdges: LearnEdge[] = [];
    for (const edge of raw.edges) {
      const from = nodeById.get(edge.from);
      const to = nodeById.get(edge.to);
      if (edge.id === "" || !from || !to || from.id === to.id) {
        droppedEdges += 1;
        continue;
      }
      if (keptEdges.some((existing) => existing.id === edge.id)) continue;
      if (countImports(from.files, to.files, structure.edges) === 0) {
        droppedEdges += 1;
        continue;
      }
      keptEdges.push({ id: edge.id, from: edge.from, to: edge.to, label: edge.label.slice(0, 40) });
    }
    if (keptEdges.length === 0) continue;

    const code = await readCodeFile(db, structure, analysisId, raw.codeFile, signal);
    if (code === null) continue;

    const steps: LearnStep[] = [];
    for (const step of raw.steps) {
      if (step.title === "" || step.body === "") continue;
      const nodes = step.nodes.filter((id) => nodeById.has(id));
      const edges = step.edges.filter((id) => keptEdges.some((edge) => edge.id === id));
      const range = step.symbol === "" ? null : readRange(code.ranges.get(step.symbol));
      const lines = clampRange(range, code.lineCount);
      steps.push({
        title: step.title.slice(0, 90),
        body: step.body,
        insight: step.insight,
        nodes,
        edges,
        lines,
      });
    }
    if (steps.length < 2) continue;

    const id = uniqueId(slugify(raw.title), usedIds);
    const placed = layoutNodes(
      keptNodes.map((node) => ({ id: node.id, label: node.label, kind: node.kind, detail: node.detail })),
      keptEdges,
    );
    lessons.push({
      id,
      module: raw.module.slice(0, 40),
      title: raw.title.slice(0, 90),
      summary: raw.summary,
      minutes: raw.minutes,
      nodes: placed,
      edges: keptEdges,
      code: { path: raw.codeFile, language: languageOf(raw.codeFile), source: code.source },
      steps,
    });
  }

  if (lessons.length === 0) throw new Error("the model returned no lesson that grounded in the stored graph");
  await replaceLessons(db, analysisId, structure.organizationId, lessons, model);
  return { stored: lessons.length, droppedEdges, model };
}

function uniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

function clampRange(range: LineRange | null, lineCount: number): [number, number] {
  const last = Math.max(1, Math.min(lineCount, MAX_CODE_LINES));
  if (range === null) return [1, Math.min(last, FALLBACK_LINES)];
  const start = Math.min(Math.max(1, range.start), last);
  const end = Math.min(Math.max(start, range.end), last);
  return [start, end];
}

type CodeFile = { source: string; lineCount: number; ranges: Map<string, LineRange> };

async function readCodeFile(
  db: Db,
  structure: { repository: { owner: string; name: string }; commitSha: string },
  analysisId: string,
  path: string,
  signal?: AbortSignal,
): Promise<CodeFile | null> {
  const file = await db.from("files").select("id, hash").eq("analysis_id", analysisId).eq("path", path).maybeSingle();
  if (file.error) throw new Error(`reading the file row failed: ${file.error.message}`);
  if (!file.data || typeof file.data.hash !== "string") return null;

  const text = await sourceAtCommit(structure.repository, structure.commitSha, path, file.data.hash, undefined, signal);
  const lines = text.split("\n");
  const source = lines.length > MAX_CODE_LINES ? lines.slice(0, MAX_CODE_LINES).join("\n") : text;

  const ranges = new Map<string, LineRange>();
  const symbols = await db.from("symbols").select("name, source_range").eq("file_id", file.data.id).limit(400);
  if (symbols.error) throw new Error(`reading the file symbols failed: ${symbols.error.message}`);
  for (const symbol of symbols.data ?? []) {
    const range = readRange(symbol.source_range);
    if (range !== null && !ranges.has(symbol.name)) ranges.set(symbol.name, range);
  }
  return { source, lineCount: lines.length, ranges };
}
