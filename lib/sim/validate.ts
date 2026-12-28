import { SIM_SCHEMA_VERSION, SIM_TEMPLATES, type SimInputKind } from "./schema.ts";

// Runtime validation for a SimulationSpec. The scene validator calls this with
// the scene's node and edge ids so every `bind` reference is checked too.

export type SimIssue = { path: string; message: string };

const KINDS: readonly SimInputKind[] = ["number", "select", "text", "toggle"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export function validateSimulation(input: unknown, nodeIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>): SimIssue[] {
  const issues: SimIssue[] = [];
  const fail = (path: string, message: string) => issues.push({ path, message });
  if (!isRecord(input)) return [{ path: "$", message: "simulation must be an object" }];
  if (input.version !== SIM_SCHEMA_VERSION) fail("$.version", `must equal ${SIM_SCHEMA_VERSION}`);
  if (typeof input.template !== "string" || !(SIM_TEMPLATES as readonly string[]).includes(input.template)) {
    fail("$.template", `must be one of ${SIM_TEMPLATES.join(", ")}`);
  }
  if (!isNonEmptyString(input.title)) fail("$.title", "must be a non-empty string");
  if (input.provenance !== "illustrative" && input.provenance !== "conceptual") {
    fail("$.provenance", 'must be "illustrative" or "conceptual"');
  }
  if (input.note !== undefined && typeof input.note !== "string") fail("$.note", "must be a string");

  if (!Array.isArray(input.inputs)) {
    fail("$.inputs", "must be an array");
  } else {
    if (input.inputs.length > 8) fail("$.inputs", "at most 8 inputs are supported");
    const ids = new Set<string>();
    input.inputs.forEach((raw, index) => {
      const path = `$.inputs[${index}]`;
      if (!isRecord(raw)) {
        fail(path, "must be an object");
        return;
      }
      if (!isNonEmptyString(raw.id)) fail(`${path}.id`, "must be a non-empty string");
      else if (ids.has(raw.id)) fail(`${path}.id`, `duplicate input id "${raw.id}"`);
      else ids.add(raw.id);
      if (!isNonEmptyString(raw.label)) fail(`${path}.label`, "must be a non-empty string");
      if (typeof raw.kind !== "string" || !(KINDS as readonly string[]).includes(raw.kind)) {
        fail(`${path}.kind`, "must be number, select, text or toggle");
        return;
      }
      if (raw.kind === "number") {
        if (typeof raw.default !== "number" || !Number.isFinite(raw.default)) fail(`${path}.default`, "a number input needs a numeric default");
        if (raw.min !== undefined && typeof raw.min !== "number") fail(`${path}.min`, "must be a number");
        if (raw.max !== undefined && typeof raw.max !== "number") fail(`${path}.max`, "must be a number");
        if (typeof raw.min === "number" && typeof raw.max === "number" && raw.min > raw.max) fail(path, "min is greater than max");
        if (raw.step !== undefined && (typeof raw.step !== "number" || raw.step <= 0)) fail(`${path}.step`, "must be positive");
      } else if (raw.kind === "select") {
        if (!Array.isArray(raw.options) || raw.options.length === 0 || !raw.options.every(isNonEmptyString)) {
          fail(`${path}.options`, "a select needs at least one option");
        } else if (typeof raw.default !== "string" || !(raw.options as string[]).includes(raw.default)) {
          fail(`${path}.default`, "must be one of the options");
        }
      } else if (raw.kind === "toggle") {
        if (typeof raw.default !== "boolean") fail(`${path}.default`, "a toggle needs a boolean default");
      } else if (typeof raw.default !== "string") {
        fail(`${path}.default`, "a text input needs a string default");
      }
    });
  }

  if (input.params !== undefined && !isRecord(input.params)) fail("$.params", "must be an object");

  if (input.bind !== undefined) {
    if (!isRecord(input.bind)) {
      fail("$.bind", "must be an object mapping roles to scene ids");
    } else {
      for (const [role, target] of Object.entries(input.bind)) {
        if (typeof target !== "string") {
          fail(`$.bind.${role}`, "must be a scene node or edge id");
        } else if (!nodeIds.has(target) && !edgeIds.has(target)) {
          fail(`$.bind.${role}`, `"${target}" is not a node or edge of the scene`);
        }
      }
    }
  }

  return issues;
}
