import type { JsonValue } from "../../lesson/schema.ts";
import type { InputValue, SimFrame } from "../schema.ts";

export type TemplateInputs = Record<string, InputValue>;
export type TemplateParams = Record<string, JsonValue>;
export type TemplateResult = { frames: SimFrame[]; output: string };
export type TemplateFn = (inputs: TemplateInputs, params: TemplateParams) => TemplateResult;
export type TemplateDef = {
  id: string;
  title: string;
  description: string;
  run: TemplateFn;
};

/** A learner-facing input problem (bad expression, unsorted array, too big). */
export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

export function num(inputs: TemplateInputs, id: string, fallback: number): number {
  const value = inputs[id];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function textOf(inputs: TemplateInputs, id: string, fallback: string): string {
  const value = inputs[id];
  return typeof value === "string" ? value : fallback;
}

export function boolOf(inputs: TemplateInputs, id: string, fallback: boolean): boolean {
  const value = inputs[id];
  return typeof value === "boolean" ? value : fallback;
}

export function numberList(value: JsonValue | undefined, fallback: number[]): number[] {
  if (!Array.isArray(value)) return fallback;
  const out: number[] = [];
  for (const item of value) {
    if (typeof item === "number" && Number.isFinite(item)) out.push(item);
    else return fallback;
  }
  return out;
}

export function stringList(value: JsonValue | undefined, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") out.push(item);
    else return fallback;
  }
  return out;
}

/** Compact number formatting for formulas and outputs. */
export function fmt(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 1000) / 1000);
}

export function listText(values: readonly number[]): string {
  return `[${values.map(fmt).join(", ")}]`;
}

/** Attach the final output to the last frame and return the result. */
export function finish(frames: SimFrame[], output: string): TemplateResult {
  if (frames.length === 0) frames.push({ title: "Done", narration: output || "No steps." });
  const last = frames[frames.length - 1];
  last.output = output;
  return { frames, output };
}

export function failFrame(title: string, message: string): TemplateResult {
  return { frames: [{ title, narration: message, error: message, output: null }], output: "" };
}
