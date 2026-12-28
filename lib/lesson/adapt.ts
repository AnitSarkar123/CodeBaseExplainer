import type { LearnLesson, LearnNodeKind } from "../learn/types.ts";
import type { ComponentKind, LessonAction, LessonScene, LessonStep } from "./schema.ts";

// Converts a repo-generated lesson (lib/learn/types) into the visual schema.
// The old lesson already holds the parser-grounded graph, narration and code;
// its per-step node/edge lists become declarative highlight and flow actions.

const COMPONENT_BY_KIND: Record<LearnNodeKind, ComponentKind> = {
  client: "client",
  edge: "api",
  server: "server",
  cache: "cache",
  database: "database",
  queue: "queue",
  worker: "worker",
  model: "class",
  source: "file",
  map: "module",
};

export function sceneFromStoredLesson(lesson: LearnLesson): LessonScene {
  const steps: LessonStep[] = lesson.steps.map((step, index) => {
    const actions: LessonAction[] = [];
    if (step.nodes.length > 0) actions.push({ kind: "highlight", at: 0, nodes: [...step.nodes] });
    if (step.edges.length > 0) actions.push({ kind: "flow", at: 0.1, duration: 0.8, edges: [...step.edges], packets: 2 });
    actions.push({ kind: "source", at: 0, path: lesson.code.path, lines: step.lines });
    return {
      id: `${lesson.id}-step-${index + 1}`,
      title: step.title,
      body: step.body,
      insight: step.insight,
      actions,
      source: { path: lesson.code.path, lines: step.lines },
    };
  });

  return {
    version: 1,
    id: lesson.id,
    title: lesson.title,
    module: lesson.module,
    summary: lesson.summary,
    minutes: lesson.minutes,
    groups: [],
    nodes: lesson.nodes.map((node) => ({
      id: node.id,
      label: node.label,
      component: COMPONENT_BY_KIND[node.kind],
      detail: node.detail,
      layout: { column: Math.round(node.x / 1.9), row: Math.round((node.y / 1.85) * 2) / 2 },
    })),
    edges: lesson.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      label: edge.label,
      kind: edge.back ? "return" : "import",
    })),
    steps,
    code: { path: lesson.code.path, language: lesson.code.language, source: lesson.code.source },
  };
}
