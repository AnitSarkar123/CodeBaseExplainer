// The Visual Learn data contract: a small isometric graph of real components,
// per-step narration, and one source snippet whose line range follows the step.
// Lessons are produced per analysis from the stored parse (lib/learn/generate).

export type LearnNodeKind =
  | "client"
  | "edge"
  | "server"
  | "cache"
  | "database"
  | "queue"
  | "worker"
  | "model"
  | "source"
  | "map";

export const LEARN_NODE_KINDS: readonly LearnNodeKind[] = [
  "client",
  "edge",
  "server",
  "cache",
  "database",
  "queue",
  "worker",
  "model",
  "source",
  "map",
];

export type LearnNode = {
  id: string;
  label: string;
  kind: LearnNodeKind;
  /** Ground-plane grid position (isometric x, y). */
  x: number;
  y: number;
  /** What clicking this component explains. */
  detail: string;
};

export type LearnEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
  /** Return traffic, drawn dashed and toned differently. */
  back?: boolean;
};

export type LearnStep = {
  title: string;
  body: string;
  insight: string;
  /** Components lit in this step. */
  nodes: string[];
  /** Edges carrying packets in this step. */
  edges: string[];
  /** 1-based inclusive line range highlighted in the lesson's snippet. */
  lines: [number, number];
};

export type LearnLesson = {
  id: string;
  module: string;
  title: string;
  summary: string;
  minutes: number;
  nodes: LearnNode[];
  edges: LearnEdge[];
  code: { path: string; language: string; source: string };
  steps: LearnStep[];
};
