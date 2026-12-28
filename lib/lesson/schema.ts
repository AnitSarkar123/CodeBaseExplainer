// The Visual Learn scene schema (v1). Lessons are plain JSON data: a graph of
// semantic components, a step timeline made of declarative actions, and the
// narration around them. Nothing in a scene is code — the engine interprets
// these records, so generated lessons can never run anything.

import type { SimulationSpec } from "../sim/schema.ts";

export const LESSON_SCHEMA_VERSION = 1;

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const COMPONENT_KINDS = [
  "client",
  "server",
  "api",
  "database",
  "cache",
  "queue",
  "worker",
  "function",
  "class",
  "module",
  "file",
  "array",
  "linkedList",
  "tree",
  "graph",
  "matrix",
  "tensor",
] as const;

export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/** Components that draw structured data instead of a solid box. */
export const DATA_COMPONENTS: readonly ComponentKind[] = ["array", "linkedList", "tree", "graph", "matrix", "tensor"];

export const EDGE_KINDS = ["call", "import", "data", "return", "control"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export type TreeNodeData = { value: JsonValue; children?: TreeNodeData[] };

/** Structured payload for data-shaped components. Validated at runtime. */
export type NodeData = {
  items?: JsonValue[];
  rows?: JsonValue[][];
  dims?: number[];
  values?: JsonValue[];
  tree?: TreeNodeData;
  graph?: { vertices: string[]; edges: Array<[string, string]> };
  file?: string;
  entries?: Array<{ key: string; value: JsonValue }>;
};

export type LessonLayoutHint = {
  /** Isometric grid column (x axis). Falls back to the computed layer. */
  column?: number;
  /** Isometric grid row (y axis). Falls back to the computed row. */
  row?: number;
  /** Optional layer override used when no column is given. */
  layer?: number;
};

export type LessonNode = {
  id: string;
  label: string;
  component: ComponentKind;
  group?: string;
  detail?: string;
  layout?: LessonLayoutHint;
  data?: NodeData;
  /** Progressive complexity: hidden until the scene reaches this level. */
  complexity?: number;
  /** Initial state label (e.g. "idle"). */
  state?: string;
  /** Repository files this component stands for (checked against the analysis). */
  paths?: string[];
};

export type LessonEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
  kind?: EdgeKind;
  /** Conditional branch: shown as taken when the active branch matches. */
  condition?: string;
  branch?: "true" | "false";
  bidirectional?: boolean;
  animated?: boolean;
  /** How the connection is justified: parsed fact, possible runtime path, or teaching simplification. */
  basis?: "static" | "runtime" | "simplified";
};

export type LessonGroup = { id: string; label: string; parent?: string; detail?: string };

export type StackFrame = { name: string; args?: JsonValue[]; line?: number };

export type AnimatedAction = {
  /** Fraction of the step (0..1) at which the action starts. */
  at: number;
  /** Fraction of the step it stays active (default: to the end of the step). */
  duration?: number;
};

export type HighlightAction = AnimatedAction & { kind: "highlight"; nodes: string[] };
export type FlowAction = AnimatedAction & {
  kind: "flow";
  edges: string[];
  packets?: number;
  label?: string;
  repeat?: number;
};
export type StateAction = AnimatedAction & { kind: "state"; node: string; state: string; from?: string };
export type VariableAction = AnimatedAction & { kind: "variable"; name: string; value: JsonValue };
export type ObjectAction = AnimatedAction & {
  kind: "object";
  title: string;
  fields: Array<{ name: string; value: JsonValue; type?: string }>;
};
export type StackAction = AnimatedAction & { kind: "stack"; op: "push" | "pop"; frame?: StackFrame };
export type TransformAction = AnimatedAction & {
  kind: "transform";
  description: string;
  input: JsonValue;
  output: JsonValue;
};
export type SourceAction = AnimatedAction & { kind: "source"; path: string; lines: [number, number] };
export type BranchAction = AnimatedAction & { kind: "branch"; condition: string; taken: boolean };
export type LoopAction = AnimatedAction & { kind: "loop"; iteration: number; of?: number; label?: string };
export type TextAction = AnimatedAction & { kind: "text"; text: string };

export type LessonAction =
  | HighlightAction
  | FlowAction
  | StateAction
  | VariableAction
  | ObjectAction
  | StackAction
  | TransformAction
  | SourceAction
  | BranchAction
  | LoopAction
  | TextAction;

export const ACTION_KINDS = [
  "highlight",
  "flow",
  "state",
  "variable",
  "object",
  "stack",
  "transform",
  "source",
  "branch",
  "loop",
  "text",
] as const;

export type LessonSourceRef = { path: string; lines: [number, number] };

export type LessonAssessment = {
  question: string;
  options: string[];
  correct: number;
  explanation: string;
};

export type LessonStep = {
  id: string;
  title: string;
  body: string;
  insight?: string;
  /** Step weight in the timeline (default 1). */
  duration?: number;
  actions: LessonAction[];
  source?: LessonSourceRef;
  assessment?: LessonAssessment;
};

export type LessonParameter = {
  id: string;
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
};

export type LessonCode = { path: string; language: string; source: string };

export type LessonScene = {
  version: typeof LESSON_SCHEMA_VERSION;
  id: string;
  title: string;
  module: string;
  summary: string;
  minutes?: number;
  groups: LessonGroup[];
  nodes: LessonNode[];
  edges: LessonEdge[];
  steps: LessonStep[];
  parameters?: LessonParameter[];
  simulation?: SimulationSpec;
  code?: LessonCode;
};
