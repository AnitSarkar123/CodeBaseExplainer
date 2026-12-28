import type { JsonValue } from "../lesson/schema.ts";

// Declarative simulation schema (v1). A scene may name one deterministic
// template and its inputs; the browser runs the template — never model- or
// repository-supplied code. Provenance labels make clear the run is an
// educational illustration, not this repository's actual execution.

export const SIM_SCHEMA_VERSION = 1;

export const SIM_TEMPLATES = [
  "array-search",
  "sort",
  "recursion",
  "swap-vars",
  "expression",
  "graph-bfs",
  "tree-traversal",
  "api-flow",
  "db-transaction",
  "queue-process",
  "concurrency",
  "async-chain",
  "matrix-multiply",
  "softmax",
  "gradient-descent",
] as const;

export type SimTemplateId = (typeof SIM_TEMPLATES)[number];

export const PROVENANCE_LABEL: Record<"illustrative" | "conceptual", string> = {
  illustrative: "Illustrative simulation — not this repository's actual execution",
  conceptual: "Conceptual model — simplified for teaching, not actual program behaviour",
};

export type SimInputKind = "number" | "select" | "text" | "toggle";
export type InputValue = number | string | boolean;

export type SimInput = {
  id: string;
  label: string;
  kind: SimInputKind;
  default: InputValue;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  placeholder?: string;
  hint?: string;
};

export type SimObject = {
  title: string;
  fields: Array<{ name: string; value: JsonValue; type?: string }>;
};

export type SimFrame = {
  title: string;
  narration: string;
  /** Role names; the scene's `bind` maps them to node/edge ids. */
  activeNodes?: string[];
  activeEdges?: string[];
  nodeStates?: Record<string, string>;
  variables?: Array<{ name: string; value: JsonValue }>;
  object?: SimObject | null;
  formula?: string;
  calculation?: string;
  sourceLines?: [number, number] | null;
  output?: string | null;
  error?: string | null;
  stack?: Array<{ name: string; args?: JsonValue[] }>;
  branch?: { condition: string; taken: boolean } | null;
  loop?: { iteration: number; of?: number } | null;
};

export type SimulationSpec = {
  version: typeof SIM_SCHEMA_VERSION;
  template: SimTemplateId;
  title: string;
  provenance: "illustrative" | "conceptual";
  note?: string;
  inputs: SimInput[];
  params?: Record<string, JsonValue>;
  /** role name → scene node/edge id */
  bind?: Record<string, string>;
};
