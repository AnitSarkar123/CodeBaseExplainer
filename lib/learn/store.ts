import type { Db } from "../agent/context.ts";
import type { Json } from "../supabase/database.types.ts";
import type { LearnEdge, LearnLesson, LearnNode, LearnNodeKind, LearnStep } from "./types.ts";

// Storage for generated Visual Learn lessons. A lesson is one row; a
// regeneration replaces the analysis's rows in one delete-then-insert.

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readNodes(value: Json): LearnNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: LearnNode[] = [];
  for (const raw of value) {
    const node = record(raw as unknown);
    if (!node) continue;
    nodes.push({
      id: text(node.id),
      label: text(node.label),
      kind: text(node.kind) as LearnNodeKind,
      x: numberOr(node.x, 0),
      y: numberOr(node.y, 0),
      detail: text(node.detail),
    });
  }
  return nodes;
}

function readEdges(value: Json): LearnEdge[] {
  if (!Array.isArray(value)) return [];
  const edges: LearnEdge[] = [];
  for (const raw of value) {
    const edge = record(raw as unknown);
    if (!edge) continue;
    edges.push({
      id: text(edge.id),
      from: text(edge.from),
      to: text(edge.to),
      label: text(edge.label),
      back: edge.back === true,
    });
  }
  return edges;
}

function readSteps(value: Json): LearnStep[] {
  if (!Array.isArray(value)) return [];
  const steps: LearnStep[] = [];
  for (const raw of value) {
    const step = record(raw as unknown);
    if (!step) continue;
    const rawLines = Array.isArray(step.lines) ? step.lines : [];
    const start = Math.max(1, numberOr(rawLines[0], 1));
    const end = Math.max(start, numberOr(rawLines[1], start));
    steps.push({
      title: text(step.title),
      body: text(step.body),
      insight: text(step.insight),
      nodes: stringList(step.nodes),
      edges: stringList(step.edges),
      lines: [start, end] as [number, number],
    });
  }
  return steps;
}

export async function readLessons(db: Db, analysisId: string): Promise<LearnLesson[]> {
  const { data, error } = await db
    .from("learn_lessons")
    .select("slug, module, title, summary, minutes, nodes, edges, steps, code_path, code_language, code_source")
    .eq("analysis_id", analysisId)
    .order("position", { ascending: true });
  if (error) throw new Error(`reading the lessons failed: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: row.slug,
    module: row.module,
    title: row.title,
    summary: row.summary,
    minutes: row.minutes,
    nodes: readNodes(row.nodes),
    edges: readEdges(row.edges),
    steps: readSteps(row.steps),
    code: { path: row.code_path, language: row.code_language, source: row.code_source },
  }));
}

export async function replaceLessons(
  db: Db,
  analysisId: string,
  organizationId: string,
  lessons: LearnLesson[],
  model: string,
): Promise<void> {
  const removed = await db.from("learn_lessons").delete().eq("analysis_id", analysisId);
  if (removed.error) throw new Error(`clearing the old lessons failed: ${removed.error.message}`);
  if (lessons.length === 0) return;

  const rows = lessons.map((lesson, index) => ({
    organization_id: organizationId,
    analysis_id: analysisId,
    position: index,
    slug: lesson.id,
    module: lesson.module,
    title: lesson.title,
    summary: lesson.summary,
    minutes: lesson.minutes,
    nodes: lesson.nodes as unknown as Json,
    edges: lesson.edges as unknown as Json,
    steps: lesson.steps as unknown as Json,
    code_path: lesson.code.path,
    code_language: lesson.code.language,
    code_source: lesson.code.source,
    model,
  }));
  const inserted = await db.from("learn_lessons").insert(rows);
  if (inserted.error) throw new Error(`saving the lessons failed: ${inserted.error.message}`);
}
