import { validateSimulation } from "../sim/validate.ts";
import {
  ACTION_KINDS,
  COMPONENT_KINDS,
  EDGE_KINDS,
  LESSON_SCHEMA_VERSION,
  type LessonAction,
  type LessonScene,
} from "./schema.ts";

// Runtime validation for scene JSON. Everything that crosses a trust boundary
// — a generated lesson, a stored row, a sample — goes through validateLesson
// before the engine sees it. Returns every problem it found, not just the first.

export type ValidationError = { path: string; message: string };
export type ValidationResult = { ok: true; lesson: LessonScene } | { ok: false; errors: ValidationError[] };

export class LessonValidationError extends Error {
  readonly errors: ValidationError[];
  constructor(errors: ValidationError[]) {
    super(`invalid lesson: ${errors.slice(0, 5).map((error) => `${error.path} ${error.message}`).join("; ")}`);
    this.name = "LessonValidationError";
    this.errors = errors;
  }
}

type Ctx = { errors: ValidationError[] };

function fail(ctx: Ctx, path: string, message: string): void {
  ctx.errors.push({ path, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isJson(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  if (isRecord(value)) return Object.values(value).every((item) => isJson(item, depth + 1));
  return false;
}

function readLines(ctx: Ctx, value: unknown, path: string): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) {
    fail(ctx, path, "must be a [start, end] pair");
    return null;
  }
  const [start, end] = value;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    fail(ctx, path, "must be two integers with 1 <= start <= end");
    return null;
  }
  return [start as number, end as number];
}

function checkNodeData(ctx: Ctx, value: unknown, path: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    fail(ctx, path, "must be an object");
    return undefined;
  }
  if (!isJson(value)) fail(ctx, path, "must contain only JSON values");
  return value;
}

function checkAction(ctx: Ctx, value: unknown, path: string, nodeIds: Set<string>, edgeIds: Set<string>): void {
  if (!isRecord(value)) {
    fail(ctx, path, "must be an object");
    return;
  }
  const kind = value.kind;
  if (typeof kind !== "string" || !(ACTION_KINDS as readonly string[]).includes(kind)) {
    fail(ctx, `${path}.kind`, `must be one of ${ACTION_KINDS.join(", ")}`);
    return;
  }
  if (!isFiniteNumber(value.at) || value.at < 0 || value.at > 1) {
    fail(ctx, `${path}.at`, "must be a number between 0 and 1");
  }
  if (value.duration !== undefined) {
    if (!isFiniteNumber(value.duration) || value.duration <= 0 || value.duration > 1) {
      fail(ctx, `${path}.duration`, "must be a number in (0, 1]");
    }
  }
  const inRange = (name: string, min: number, max: number): void => {
    const n = value[name];
    if (n !== undefined && (!Number.isInteger(n) || (n as number) < min || (n as number) > max)) {
      fail(ctx, `${path}.${name}`, `must be an integer between ${min} and ${max}`);
    }
  };

  switch (kind as LessonAction["kind"]) {
    case "highlight": {
      if (!Array.isArray(value.nodes) || value.nodes.length === 0) {
        fail(ctx, `${path}.nodes`, "must be a non-empty array of node ids");
      } else {
        for (const id of value.nodes) {
          if (typeof id !== "string" || !nodeIds.has(id)) fail(ctx, `${path}.nodes`, `references unknown node "${String(id)}"`);
        }
      }
      break;
    }
    case "flow": {
      if (!Array.isArray(value.edges) || value.edges.length === 0) {
        fail(ctx, `${path}.edges`, "must be a non-empty array of edge ids");
      } else {
        for (const id of value.edges) {
          if (typeof id !== "string" || !edgeIds.has(id)) fail(ctx, `${path}.edges`, `references unknown edge "${String(id)}"`);
        }
      }
      inRange("packets", 1, 12);
      inRange("repeat", 1, 200);
      if (value.label !== undefined && typeof value.label !== "string") fail(ctx, `${path}.label`, "must be a string");
      break;
    }
    case "state": {
      if (typeof value.node !== "string" || !nodeIds.has(value.node)) fail(ctx, `${path}.node`, "references an unknown node");
      if (!isNonEmptyString(value.state)) fail(ctx, `${path}.state`, "must be a non-empty string");
      if (value.from !== undefined && typeof value.from !== "string") fail(ctx, `${path}.from`, "must be a string");
      break;
    }
    case "variable": {
      if (!isNonEmptyString(value.name)) fail(ctx, `${path}.name`, "must be a non-empty string");
      if (!isJson(value.value)) fail(ctx, `${path}.value`, "must be a JSON value");
      break;
    }
    case "object": {
      if (!isNonEmptyString(value.title)) fail(ctx, `${path}.title`, "must be a non-empty string");
      if (!Array.isArray(value.fields)) {
        fail(ctx, `${path}.fields`, "must be an array");
      } else {
        value.fields.forEach((field, index) => {
          if (!isRecord(field) || !isNonEmptyString(field.name) || !isJson(field.value)) {
            fail(ctx, `${path}.fields[${index}]`, "must be { name, value } with JSON value");
          }
        });
      }
      break;
    }
    case "stack": {
      if (value.op !== "push" && value.op !== "pop") fail(ctx, `${path}.op`, 'must be "push" or "pop"');
      if (value.op === "push") {
        if (!isRecord(value.frame) || !isNonEmptyString(value.frame.name)) {
          fail(ctx, `${path}.frame`, "a push needs a frame with a name");
        } else {
          if (value.frame.args !== undefined && (!Array.isArray(value.frame.args) || !isJson(value.frame.args))) {
            fail(ctx, `${path}.frame.args`, "must be a JSON array");
          }
          if (value.frame.line !== undefined && !Number.isInteger(value.frame.line)) {
            fail(ctx, `${path}.frame.line`, "must be an integer");
          }
        }
      }
      break;
    }
    case "transform": {
      if (!isNonEmptyString(value.description)) fail(ctx, `${path}.description`, "must be a non-empty string");
      if (!isJson(value.input)) fail(ctx, `${path}.input`, "must be a JSON value");
      if (!isJson(value.output)) fail(ctx, `${path}.output`, "must be a JSON value");
      break;
    }
    case "source": {
      if (!isNonEmptyString(value.path)) fail(ctx, `${path}.path`, "must be a non-empty string");
      readLines(ctx, value.lines, `${path}.lines`);
      break;
    }
    case "branch": {
      if (!isNonEmptyString(value.condition)) fail(ctx, `${path}.condition`, "must be a non-empty string");
      if (typeof value.taken !== "boolean") fail(ctx, `${path}.taken`, "must be a boolean");
      break;
    }
    case "loop": {
      if (!Number.isInteger(value.iteration) || (value.iteration as number) < 0) fail(ctx, `${path}.iteration`, "must be a non-negative integer");
      inRange("of", 1, 1_000_000);
      if (value.label !== undefined && typeof value.label !== "string") fail(ctx, `${path}.label`, "must be a string");
      break;
    }
    case "text": {
      if (!isNonEmptyString(value.text)) fail(ctx, `${path}.text`, "must be a non-empty string");
      break;
    }
  }
}

export function validateLesson(input: unknown): ValidationResult {
  const ctx: Ctx = { errors: [] };
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "lesson must be an object" }] };

  if (input.version !== LESSON_SCHEMA_VERSION) {
    fail(ctx, "$.version", `must equal ${LESSON_SCHEMA_VERSION}`);
    return { ok: false, errors: ctx.errors };
  }
  for (const field of ["id", "title", "module", "summary"]) {
    if (!isNonEmptyString(input[field])) fail(ctx, `$.${field}`, "must be a non-empty string");
  }
  if (input.minutes !== undefined && (!isFiniteNumber(input.minutes) || input.minutes <= 0)) {
    fail(ctx, "$.minutes", "must be a positive number");
  }

  // Groups
  const groupIds = new Set<string>();
  if (!Array.isArray(input.groups)) {
    fail(ctx, "$.groups", "must be an array");
  } else {
    input.groups.forEach((group, index) => {
      const path = `$.groups[${index}]`;
      if (!isRecord(group) || !isNonEmptyString(group.id) || !isNonEmptyString(group.label)) {
        fail(ctx, path, "must be { id, label }");
        return;
      }
      if (groupIds.has(group.id)) fail(ctx, `${path}.id`, `duplicate group id "${group.id}"`);
      groupIds.add(group.id);
    });
    input.groups.forEach((group, index) => {
      if (isRecord(group) && group.parent !== undefined) {
        if (typeof group.parent !== "string" || !groupIds.has(group.parent)) {
          fail(ctx, `$.groups[${index}].parent`, "references an unknown group");
        } else if (group.parent === group.id) {
          fail(ctx, `$.groups[${index}].parent`, "a group cannot be its own parent");
        }
      }
    });
  }

  // Nodes
  const nodeIds = new Set<string>();
  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    fail(ctx, "$.nodes", "must be a non-empty array");
  } else {
    input.nodes.forEach((node, index) => {
      const path = `$.nodes[${index}]`;
      if (!isRecord(node)) {
        fail(ctx, path, "must be an object");
        return;
      }
      if (!isNonEmptyString(node.id)) fail(ctx, `${path}.id`, "must be a non-empty string");
      else if (nodeIds.has(node.id)) fail(ctx, `${path}.id`, `duplicate node id "${node.id}"`);
      else nodeIds.add(node.id);
      if (!isNonEmptyString(node.label)) fail(ctx, `${path}.label`, "must be a non-empty string");
      if (typeof node.component !== "string" || !(COMPONENT_KINDS as readonly string[]).includes(node.component)) {
        fail(ctx, `${path}.component`, `must be one of ${COMPONENT_KINDS.join(", ")}`);
      }
      if (node.group !== undefined && (typeof node.group !== "string" || !groupIds.has(node.group))) {
        fail(ctx, `${path}.group`, "references an unknown group");
      }
      if (node.layout !== undefined && !isRecord(node.layout)) fail(ctx, `${path}.layout`, "must be an object");
      if (node.complexity !== undefined && (!isFiniteNumber(node.complexity) || node.complexity < 0)) {
        fail(ctx, `${path}.complexity`, "must be a non-negative number");
      }
      if (node.state !== undefined && typeof node.state !== "string") fail(ctx, `${path}.state`, "must be a string");
      if (node.paths !== undefined && (!Array.isArray(node.paths) || !node.paths.every(isNonEmptyString))) {
        fail(ctx, `${path}.paths`, "must be an array of file paths");
      }
      checkNodeData(ctx, node.data, `${path}.data`);
    });
  }

  // Edges
  const edgeIds = new Set<string>();
  if (!Array.isArray(input.edges)) {
    fail(ctx, "$.edges", "must be an array");
  } else {
    input.edges.forEach((edge, index) => {
      const path = `$.edges[${index}]`;
      if (!isRecord(edge)) {
        fail(ctx, path, "must be an object");
        return;
      }
      if (!isNonEmptyString(edge.id)) fail(ctx, `${path}.id`, "must be a non-empty string");
      else if (edgeIds.has(edge.id)) fail(ctx, `${path}.id`, `duplicate edge id "${edge.id}"`);
      else edgeIds.add(edge.id);
      if (typeof edge.from !== "string" || !nodeIds.has(edge.from)) fail(ctx, `${path}.from`, "references an unknown node");
      if (typeof edge.to !== "string" || !nodeIds.has(edge.to)) fail(ctx, `${path}.to`, "references an unknown node");
      if (edge.kind !== undefined && (typeof edge.kind !== "string" || !(EDGE_KINDS as readonly string[]).includes(edge.kind))) {
        fail(ctx, `${path}.kind`, `must be one of ${EDGE_KINDS.join(", ")}`);
      }
      if (edge.branch !== undefined && edge.branch !== "true" && edge.branch !== "false") {
        fail(ctx, `${path}.branch`, 'must be "true" or "false"');
      }
      if (edge.branch !== undefined && !isNonEmptyString(edge.condition) && typeof edge.label !== "string") {
        // allowed: the branch label can come from the edge label instead
      }
      if (edge.bidirectional !== undefined && typeof edge.bidirectional !== "boolean") fail(ctx, `${path}.bidirectional`, "must be a boolean");
      if (edge.animated !== undefined && typeof edge.animated !== "boolean") fail(ctx, `${path}.animated`, "must be a boolean");
      if (edge.basis !== undefined && edge.basis !== "static" && edge.basis !== "runtime" && edge.basis !== "simplified") {
        fail(ctx, `${path}.basis`, 'must be "static", "runtime" or "simplified"');
      }
    });
  }

  // Steps
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    fail(ctx, "$.steps", "must be a non-empty array");
  } else {
    const stepIds = new Set<string>();
    input.steps.forEach((step, index) => {
      const path = `$.steps[${index}]`;
      if (!isRecord(step)) {
        fail(ctx, path, "must be an object");
        return;
      }
      if (!isNonEmptyString(step.id)) fail(ctx, `${path}.id`, "must be a non-empty string");
      else if (stepIds.has(step.id)) fail(ctx, `${path}.id`, `duplicate step id "${step.id}"`);
      else stepIds.add(step.id);
      if (!isNonEmptyString(step.title)) fail(ctx, `${path}.title`, "must be a non-empty string");
      if (!isNonEmptyString(step.body)) fail(ctx, `${path}.body`, "must be a non-empty string");
      if (step.insight !== undefined && typeof step.insight !== "string") fail(ctx, `${path}.insight`, "must be a string");
      if (step.duration !== undefined && (!isFiniteNumber(step.duration) || step.duration <= 0)) {
        fail(ctx, `${path}.duration`, "must be a positive number");
      }
      if (!Array.isArray(step.actions)) {
        fail(ctx, `${path}.actions`, "must be an array");
      } else {
        step.actions.forEach((action, actionIndex) =>
          checkAction(ctx, action, `${path}.actions[${actionIndex}]`, nodeIds, edgeIds),
        );
      }
      if (step.source !== undefined) {
        if (!isRecord(step.source) || !isNonEmptyString(step.source.path)) fail(ctx, `${path}.source`, "must be { path, lines }");
        else readLines(ctx, step.source.lines, `${path}.source.lines`);
      }
      if (step.assessment !== undefined) {
        const assessment = step.assessment;
        if (!isRecord(assessment)) fail(ctx, `${path}.assessment`, "must be an object");
        else {
          if (!isNonEmptyString(assessment.question)) fail(ctx, `${path}.assessment.question`, "must be a string");
          if (!Array.isArray(assessment.options) || assessment.options.length < 2 || !assessment.options.every(isNonEmptyString)) {
            fail(ctx, `${path}.assessment.options`, "must be at least two strings");
          } else if (!Number.isInteger(assessment.correct) || (assessment.correct as number) < 0 || (assessment.correct as number) >= assessment.options.length) {
            fail(ctx, `${path}.assessment.correct`, "must index an option");
          }
          if (!isNonEmptyString(assessment.explanation)) fail(ctx, `${path}.assessment.explanation`, "must be a string");
        }
      }
    });
  }

  // Parameters
  if (input.parameters !== undefined) {
    if (!Array.isArray(input.parameters)) fail(ctx, "$.parameters", "must be an array");
    else {
      const paramIds = new Set<string>();
      input.parameters.forEach((param, index) => {
        const path = `$.parameters[${index}]`;
        if (!isRecord(param) || !isNonEmptyString(param.id) || !isNonEmptyString(param.label) || !isFiniteNumber(param.value)) {
          fail(ctx, path, "must be { id, label, value }");
          return;
        }
        if (paramIds.has(param.id)) fail(ctx, `${path}.id`, `duplicate parameter id "${param.id}"`);
        paramIds.add(param.id);
        if (param.min !== undefined && !isFiniteNumber(param.min)) fail(ctx, `${path}.min`, "must be a number");
        if (param.max !== undefined && !isFiniteNumber(param.max)) fail(ctx, `${path}.max`, "must be a number");
        if (isFiniteNumber(param.min) && isFiniteNumber(param.max) && param.min > param.max) fail(ctx, path, "min is greater than max");
        if (param.step !== undefined && (!isFiniteNumber(param.step) || param.step <= 0)) fail(ctx, `${path}.step`, "must be positive");
      });
    }
  }

  // Simulation
  if (input.simulation !== undefined) {
    for (const issue of validateSimulation(input.simulation, nodeIds, edgeIds)) {
      fail(ctx, `$.simulation${issue.path.slice(1)}`, issue.message);
    }
  }

  // Code
  if (input.code !== undefined) {
    if (!isRecord(input.code) || !isNonEmptyString(input.code.path) || !isNonEmptyString(input.code.language) || typeof input.code.source !== "string") {
      fail(ctx, "$.code", "must be { path, language, source }");
    }
  }

  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors };
  return { ok: true, lesson: input as unknown as LessonScene };
}

export function assertValidLesson(input: unknown): LessonScene {
  const result = validateLesson(input);
  if (!result.ok) throw new LessonValidationError(result.errors);
  return result.lesson;
}
