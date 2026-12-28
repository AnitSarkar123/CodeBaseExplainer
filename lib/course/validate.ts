import { validateLesson } from "../lesson/validate.ts";
import type { LessonScene } from "../lesson/schema.ts";
import {
  CLAIM_BASES,
  COURSE_SCHEMA_VERSION,
  COURSE_SUBJECTS,
  DIFFICULTIES,
  edgeKey,
  symbolKey,
  type CourseGrounding,
  type CourseLesson,
  type CourseOutline,
  type CourseSubject,
  type Difficulty,
} from "./schema.ts";

// Runtime validation for course outlines and lesson documents, plus the
// source-grounding rules that reject invented files, symbols or edges.

export type ValidationIssue = { path: string; message: string };

type Ctx = { errors: ValidationIssue[] };

function fail(ctx: Ctx, path: string, message: string): void {
  ctx.errors.push({ path, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    const s = text(item);
    if (s === null) return null;
    out.push(s);
  }
  return out;
}

function isSubject(value: unknown): value is CourseSubject {
  return typeof value === "string" && (COURSE_SUBJECTS as readonly string[]).includes(value);
}

function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === "string" && (DIFFICULTIES as readonly string[]).includes(value);
}

/** A directory is valid when at least one stored file lives under it. */
export function directoryExists(dir: string, grounding: CourseGrounding): boolean {
  if (grounding.files.has(dir)) return true;
  const prefix = `${dir.replace(/\/$/, "")}/`;
  for (const file of grounding.files) if (file.startsWith(prefix)) return true;
  return false;
}

export function sceneGroundingIssues(scene: LessonScene, grounding: CourseGrounding): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const nodePaths = new Map<string, string[]>();
  for (const node of scene.nodes) {
    for (const path of node.paths ?? []) {
      if (!grounding.files.has(path)) {
        issues.push({ path: `scene.nodes.${node.id}.paths`, message: `unknown file "${path}"` });
      }
    }
    nodePaths.set(node.id, node.paths ?? []);
  }
  for (const edge of scene.edges) {
    const basis = edge.basis ?? "static";
    if (basis !== "static") continue;
    const from = nodePaths.get(edge.from) ?? [];
    const to = nodePaths.get(edge.to) ?? [];
    if (from.length === 0 || to.length === 0) {
      issues.push({
        path: `scene.edges.${edge.id}`,
        message: "a statically verified edge needs file paths on both nodes (or a runtime/simplified basis)",
      });
      continue;
    }
    let found = false;
    for (const a of from) {
      for (const b of to) {
        if (grounding.edges.has(edgeKey(a, b))) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (!found) {
      issues.push({
        path: `scene.edges.${edge.id}`,
        message: `no parsed import connects ${from.join(", ")} to ${to.join(", ")} (label it runtime or simplified)`,
      });
    }
  }
  for (const step of scene.steps) {
    if (step.source && !grounding.files.has(step.source.path)) {
      issues.push({ path: `scene.steps.${step.id}.source`, message: `unknown file "${step.source.path}"` });
    }
    for (const action of step.actions) {
      if (action.kind === "source" && !grounding.files.has(action.path)) {
        issues.push({ path: `scene.steps.${step.id}.actions`, message: `unknown file "${action.path}"` });
      }
    }
  }
  if (scene.code && !grounding.files.has(scene.code.path)) {
    issues.push({ path: "scene.code.path", message: `unknown file "${scene.code.path}"` });
  }
  return issues;
}

export type OutlineResult =
  | { ok: true; outline: CourseOutline; dropped: string[] }
  | { ok: false; errors: ValidationIssue[] };

export function validateOutline(input: unknown, grounding: CourseGrounding, maxLessons = 24): OutlineResult {
  const ctx: Ctx = { errors: [] };
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "outline must be an object" }] };
  if (input.version !== COURSE_SCHEMA_VERSION) return { ok: false, errors: [{ path: "$.version", message: `must equal ${COURSE_SCHEMA_VERSION}` }] };
  if (!text(input.title)) fail(ctx, "$.title", "must be a non-empty string");
  if (!text(input.summary)) fail(ctx, "$.summary", "must be a non-empty string");
  const technologies = stringArray(input.technologies);
  if (technologies === null) fail(ctx, "$.technologies", "must be an array of strings");

  if (!Array.isArray(input.modules) || input.modules.length === 0) {
    fail(ctx, "$.modules", "must be a non-empty array");
    return { ok: false, errors: ctx.errors };
  }

  const moduleIds = new Set<string>();
  const lessonIds = new Set<string>();
  const dropped: string[] = [];
  const keptModules: CourseOutline["modules"] = [];

  input.modules.forEach((moduleInput, moduleIndex) => {
    const modulePath = `$.modules[${moduleIndex}]`;
    if (!isRecord(moduleInput)) {
      fail(ctx, modulePath, "must be an object");
      return;
    }
    const moduleId = text(moduleInput.id);
    const moduleTitle = text(moduleInput.title);
    if (!moduleId) fail(ctx, `${modulePath}.id`, "must be a non-empty string");
    else if (moduleIds.has(moduleId)) fail(ctx, `${modulePath}.id`, `duplicate module id "${moduleId}"`);
    else moduleIds.add(moduleId);
    if (!moduleTitle) fail(ctx, `${modulePath}.title`, "must be a non-empty string");
    if (!text(moduleInput.summary)) fail(ctx, `${modulePath}.summary`, "must be a non-empty string");
    if (!Array.isArray(moduleInput.lessons)) {
      fail(ctx, `${modulePath}.lessons`, "must be an array");
      return;
    }

    const lessons: CourseOutline["modules"][number]["lessons"] = [];
    moduleInput.lessons.forEach((lessonInput, lessonIndex) => {
      const path = `${modulePath}.lessons[${lessonIndex}]`;
      if (!isRecord(lessonInput)) {
        fail(ctx, path, "must be an object");
        return;
      }
      const id = text(lessonInput.id);
      const title = text(lessonInput.title);
      if (!id) fail(ctx, `${path}.id`, "must be a non-empty string");
      if (!title) fail(ctx, `${path}.title`, "must be a non-empty string");
      if (!isSubject(lessonInput.subject)) fail(ctx, `${path}.subject`, "must be a known course subject");
      if (!isDifficulty(lessonInput.difficulty)) fail(ctx, `${path}.difficulty`, "must be introductory, intermediate or advanced");
      const summary = text(lessonInput.summary);
      if (!summary) fail(ctx, `${path}.summary`, "must be a non-empty string");
      const scope = isRecord(lessonInput.scope) ? lessonInput.scope : null;
      const dirs = scope ? stringArray(scope.dirs) : null;
      const files = scope ? stringArray(scope.files) : null;
      const symbols = scope ? stringArray(scope.symbols) : null;
      if (!scope || dirs === null || files === null || symbols === null) {
        fail(ctx, `${path}.scope`, "must be { dirs: string[], files: string[], symbols: string[] }");
        return;
      }
      const prerequisites = stringArray(lessonInput.prerequisites ?? []);
      if (prerequisites === null) fail(ctx, `${path}.prerequisites`, "must be an array of lesson ids");
      if (ctx.errors.length > 0) return;

      // Grounding: every path a lesson claims must exist in the stored parse.
      const badDirs = dirs.filter((dir) => !directoryExists(dir, grounding));
      const badFiles = files.filter((file) => !grounding.files.has(file));
      const badSymbols = symbols.filter((symbol) => !grounding.symbols.has(symbol));
      if (badDirs.length > 0 || badFiles.length > 0 || badSymbols.length > 0) {
        dropped.push(`${id ?? "?"} (scope not found: ${[...badDirs, ...badFiles, ...badSymbols].join(", ")})`);
        return;
      }
      if (id && lessonIds.has(id)) {
        dropped.push(`${id} (duplicate lesson id)`);
        return;
      }
      if (id) lessonIds.add(id);
      lessons.push({
        id: id as string,
        title: title as string,
        subject: lessonInput.subject as CourseSubject,
        summary: summary as string,
        difficulty: lessonInput.difficulty as Difficulty,
        scope: { dirs, files, symbols },
        prerequisites: prerequisites ?? [],
      });
    });

    if (lessons.length > 0) {
      keptModules.push({
        id: moduleId as string,
        title: moduleTitle as string,
        summary: (text(moduleInput.summary) as string) ?? "",
        lessons: lessons.slice(0, Math.max(0, maxLessons)),
      });
    }
  });

  if (ctx.errors.length === 0) {
    // Prerequisites must name a lesson that survived grounding.
    const allIds = new Set(keptModules.flatMap((chapter) => chapter.lessons.map((lesson) => lesson.id)));
    for (const chapter of keptModules) {
      for (const lesson of chapter.lessons) {
        lesson.prerequisites = lesson.prerequisites.filter((id) => id !== lesson.id && allIds.has(id));
      }
    }
    let total = 0;
    for (const chapter of keptModules) {
      const room = maxLessons - total;
      chapter.lessons = chapter.lessons.slice(0, Math.max(0, room));
      total += chapter.lessons.length;
    }
  }

  if (ctx.errors.length === 0 && keptModules.every((chapter) => chapter.lessons.length === 0)) {
    fail(ctx, "$.modules", "no lesson survived grounding against the stored parse");
  }
  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors };
  if (technologies === null) return { ok: false, errors: ctx.errors };

  return {
    ok: true,
    dropped,
    outline: {
      version: COURSE_SCHEMA_VERSION,
      title: text(input.title) as string,
      summary: text(input.summary) as string,
      technologies,
      modules: keptModules,
    },
  };
}

export type LessonResult = { ok: true; lesson: CourseLesson } | { ok: false; errors: ValidationIssue[] };
export type LessonDocument = Omit<CourseLesson, "scene">;
export type DocumentResult = { ok: true; document: LessonDocument } | { ok: false; errors: ValidationIssue[] };
export type SceneResult = { ok: true; scene: LessonScene } | { ok: false; errors: ValidationIssue[] };

export function validateLessonDocument(input: unknown, planId: string, grounding: CourseGrounding): DocumentResult {
  const ctx: Ctx = { errors: [] };
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "lesson must be an object" }] };
  if (text(input.id) !== planId) fail(ctx, "$.id", `must equal the planned lesson id "${planId}"`);
  if (!text(input.title)) fail(ctx, "$.title", "must be a non-empty string");
  if (!isSubject(input.subject)) fail(ctx, "$.subject", "must be a known course subject");
  if (!isDifficulty(input.difficulty)) fail(ctx, "$.difficulty", "must be introductory, intermediate or advanced");
  if (!text(input.summary)) fail(ctx, "$.summary", "must be a non-empty string");

  const objectives = stringArray(input.objectives);
  if (objectives === null || objectives.length === 0) fail(ctx, "$.objectives", "must be a non-empty array of strings");
  const prerequisites = stringArray(input.prerequisites ?? []);
  if (prerequisites === null) fail(ctx, "$.prerequisites", "must be an array of strings");
  if (!text(input.introduction)) fail(ctx, "$.introduction", "must be a non-empty string");
  if (!text(input.technical)) fail(ctx, "$.technical", "must be a non-empty string");

  if (!Array.isArray(input.claims) || input.claims.length === 0) {
    fail(ctx, "$.claims", "must be a non-empty array");
  } else {
    input.claims.forEach((claim, index) => {
      if (!isRecord(claim) || !text(claim.text) || typeof claim.basis !== "string" || !(CLAIM_BASES as readonly string[]).includes(claim.basis)) {
        fail(ctx, `$.claims[${index}]`, `must be { text, basis: ${CLAIM_BASES.join(" | ")} }`);
      }
    });
  }

  if (!Array.isArray(input.misconceptions) || input.misconceptions.length === 0) {
    fail(ctx, "$.misconceptions", "must be a non-empty array");
  } else {
    input.misconceptions.forEach((item, index) => {
      if (!isRecord(item) || !text(item.misconception) || !text(item.correction)) {
        fail(ctx, `$.misconceptions[${index}]`, "must be { misconception, correction }");
      }
    });
  }

  if (!Array.isArray(input.review) || input.review.length === 0) {
    fail(ctx, "$.review", "must be a non-empty array");
  } else {
    input.review.forEach((item, index) => {
      if (!isRecord(item) || !text(item.question) || !text(item.answer)) {
        fail(ctx, `$.review[${index}]`, "must be { question, answer }");
      }
    });
  }

  if (!Array.isArray(input.exercises) || input.exercises.length === 0) {
    fail(ctx, "$.exercises", "must be a non-empty array");
  } else {
    input.exercises.forEach((exercise, index) => {
      if (
        !isRecord(exercise) ||
        !text(exercise.question) ||
        !Array.isArray(exercise.options) ||
        exercise.options.length < 2 ||
        !exercise.options.every((option) => text(option) !== null) ||
        !Number.isInteger(exercise.correct) ||
        (exercise.correct as number) < 0 ||
        (exercise.correct as number) >= exercise.options.length ||
        !text(exercise.explanation)
      ) {
        fail(ctx, `$.exercises[${index}]`, "must be { question, options (2+), correct index, explanation }");
      }
    });
  }

  if (!Array.isArray(input.sources) || input.sources.length === 0) {
    fail(ctx, "$.sources", "must be a non-empty array");
  } else {
    input.sources.forEach((source, index) => {
      if (!isRecord(source)) {
        fail(ctx, `$.sources[${index}]`, "must be { path, symbol? }");
        return;
      }
      const sourcePath = text(source.path);
      if (sourcePath === null) {
        fail(ctx, `$.sources[${index}]`, "must be { path, symbol? }");
        return;
      }
      if (!grounding.files.has(sourcePath)) {
        fail(ctx, `$.sources[${index}].path`, `unknown file "${sourcePath}"`);
      }
      if (source.symbol !== undefined) {
        if (typeof source.symbol !== "string" || !grounding.symbols.has(source.symbol)) {
          fail(ctx, `$.sources[${index}].symbol`, `unknown symbol "${String(source.symbol)}"`);
        } else if (!grounding.fileSymbols.has(symbolKey(sourcePath, source.symbol))) {
          fail(ctx, `$.sources[${index}].symbol`, `"${source.symbol}" is not declared in ${sourcePath}`);
        }
      }
    });
  }

  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors };
  return { ok: true, document: input as unknown as LessonDocument };
}

export function validateLessonScene(input: unknown, planId: string, grounding: CourseGrounding): SceneResult {
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "scene must be an object" }] };
  const sceneResult = validateLesson(input);
  if (!sceneResult.ok) return { ok: false, errors: sceneResult.errors };
  const errors: ValidationIssue[] = [];
  const scene = sceneResult.lesson;
  if (scene.id !== planId) errors.push({ path: "$.id", message: `must equal "${planId}"` });
  if (scene.nodes.length < 2) errors.push({ path: "$.nodes", message: "a lesson scene needs at least two components" });
  if (scene.steps.length < 3) errors.push({ path: "$.steps", message: "a lesson scene needs at least three steps" });
  for (const issue of sceneGroundingIssues(scene, grounding)) errors.push({ path: `$.${issue.path}`, message: issue.message });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, scene };
}

export function validateCourseLesson(input: unknown, planId: string, grounding: CourseGrounding): LessonResult {
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "lesson must be an object" }] };
  const doc = validateLessonDocument(input, planId, grounding);
  const scene = validateLessonScene(input.scene, planId, grounding);
  const errors: ValidationIssue[] = [
    ...(doc.ok ? [] : doc.errors),
    ...(scene.ok ? [] : scene.errors.map((error) => ({ path: `$.scene${error.path.slice(1)}`, message: error.message }))),
  ];
  if (errors.length > 0) return { ok: false, errors };
  if (!isRecord(input)) return { ok: false, errors: [{ path: "$", message: "lesson must be an object" }] };
  return { ok: true, lesson: { ...(input as unknown as LessonDocument), scene: (scene as { ok: true; scene: LessonScene }).scene } };
}
