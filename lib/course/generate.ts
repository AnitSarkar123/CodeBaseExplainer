import type { Db } from "../agent/context.ts";
import { getAiClient, type ChatCompletionOptions, type JsonSchema } from "../ai/client.ts";
import { getActiveProvider, getAiConfig } from "../ai/config.ts";
import { sourceAtCommit } from "../retrieval/source.ts";
import { LESSON_SCHEMA_VERSION, type LessonScene } from "../lesson/schema.ts";
import type { LessonEvidence, OutlineEvidence } from "./evidence.ts";
import {
  COURSE_DOCUMENT_SCHEMA,
  COURSE_DOCUMENT_SYSTEM,
  COURSE_LESSON_CORRECTION,
  COURSE_OUTLINE_SCHEMA,
  COURSE_OUTLINE_SYSTEM,
  COURSE_SCENE_SCHEMA,
  COURSE_SCENE_SYSTEM,
  COURSE_VERIFY_SCHEMA,
  COURSE_VERIFY_SYSTEM,
  courseLessonMessage,
  courseOutlineMessage,
  courseSceneMessage,
  courseVerifyMessage,
} from "./prompt.ts";
import {
  COURSE_SCHEMA_VERSION,
  type CourseGrounding,
  type CourseLesson,
  type CourseLessonPlan,
  type CourseOutline,
  type CourseSubject,
} from "./schema.ts";
import {
  validateCourseLesson,
  validateLessonDocument,
  validateLessonScene,
  validateOutline,
  type LessonDocument,
  type ValidationIssue,
} from "./validate.ts";
import { filterEligible } from "./subjects.ts";

// The three stages of course generation, kept as separate functions:
//   generate → validate → (correct on findings) → verify claims → (correct)
// Every model output crosses a trust boundary and is validated, then grounded
// against the parsed structure; corrections re-prompt with the exact findings.

export type RunMode = "standard" | "deep" | "exhaustive";

type CompleteResult = { content: string; model: string; tokens: { prompt: number; completion: number } };

const MAX_DOCUMENT_TOKENS = 7_000;
const MAX_SCENE_TOKENS = 8_000;
const MAX_OUTLINE_TOKENS = 12_000;

function parseJson(content: string): unknown {
  const trimmed = content.trim();
  const withoutFence = trimmed.startsWith("```") ? trimmed.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim() : trimmed;
  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf("{");
    const end = withoutFence.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(withoutFence.slice(start, end + 1));
      } catch {
        // fall through to the error below
      }
    }
    throw new Error(`the model did not return JSON (starts with: ${withoutFence.slice(0, 120)} ... ends with: ${withoutFence.slice(-120)})`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function completeJson(
  system: string,
  user: string,
  schema: JsonSchema,
  role: "lesson" | "verify",
  maxTokens: number,
): Promise<CompleteResult> {
  getAiClient();
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const provider = getActiveProvider(config);
  const model = role === "lesson" ? provider.lessonModel : provider.verifyModel;
  const client = getAiClient();
  const options: ChatCompletionOptions = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    responseFormat: { type: "json_schema", json_schema: schema },
    maxTokens,
  };
  const response = await client.complete(options);
  const content = response.choices[0]?.message.content?.trim() ?? "";
  if (content === "") throw new Error(`${model} returned an empty response`);
  return {
    content,
    model,
    tokens: {
      prompt: response.usage?.promptTokens ?? 0,
      completion: response.usage?.completionTokens ?? 0,
    },
  };
}

function describeIssues(issues: ValidationIssue[]): string {
  return issues
    .slice(0, 20)
    .map((issue) => `- ${issue.path}: ${issue.message}`)
    .join("\n");
}

export type OutlineGeneration = { outline: CourseOutline; dropped: string[]; model: string; corrected: boolean };

export async function generateOutline(
  evidence: OutlineEvidence,
  grounding: CourseGrounding,
  mode: RunMode,
): Promise<OutlineGeneration> {
  const user = courseOutlineMessage(evidence, mode);
  const first = await completeJson(COURSE_OUTLINE_SYSTEM, user, COURSE_OUTLINE_SCHEMA, "lesson", MAX_OUTLINE_TOKENS);

  const normalise = (value: unknown): unknown => (isRecord(value) ? { version: COURSE_SCHEMA_VERSION, ...value } : value);
  const eligible = new Set(evidence.eligibleSubjects);
  const narrow = (value: unknown): unknown => {
    if (!isRecord(value) || !Array.isArray(value.modules)) return value;
    const modules = value.modules
      .map((chapter) => {
        if (!isRecord(chapter) || !Array.isArray(chapter.lessons)) return chapter;
        return { ...chapter, lessons: filterEligible(chapter.lessons as Array<{ subject: CourseSubject }>, eligible) };
      })
      .filter((chapter) => isRecord(chapter) && Array.isArray(chapter.lessons) && chapter.lessons.length > 0);
    return { ...value, modules };
  };

  let result = validateOutline(normalise(narrow(parseJson(first.content))), grounding);
  let corrected = false;

  if (!result.ok) {
    corrected = true;
    const retry = await completeJson(
      COURSE_OUTLINE_SYSTEM,
      `${user}\n\n${COURSE_LESSON_CORRECTION}${describeIssues(result.errors)}`,
      COURSE_OUTLINE_SCHEMA,
      "lesson",
      MAX_OUTLINE_TOKENS,
    );
    result = validateOutline(normalise(narrow(parseJson(retry.content))), grounding);
    if (!result.ok) {
      throw new Error(`the outline failed validation after correction: ${describeIssues(result.errors)}`);
    }
    return { outline: result.outline, dropped: result.dropped, model: retry.model, corrected };
  }

  return { outline: result.outline, dropped: result.dropped, model: first.model, corrected };
}

function normaliseDocument(raw: unknown, plan: CourseLessonPlan): unknown {
  if (!isRecord(raw)) return raw;
  return { version: COURSE_SCHEMA_VERSION, id: plan.id, ...raw };
}

function normaliseScene(raw: unknown, plan: CourseLessonPlan, document: LessonDocument): unknown {
  if (!isRecord(raw)) return raw;
  return {
    version: LESSON_SCHEMA_VERSION,
    id: plan.id,
    title: document.title,
    module: plan.subject,
    summary: plan.summary,
    minutes: 4,
    groups: [],
    ...raw,
    version2: undefined,
  };
}

function cleanScene(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const { version2: _dropped, ...rest } = value;
  void _dropped;
  return rest;
}

export async function generateLessonDocument(
  evidence: LessonEvidence,
  grounding: CourseGrounding,
  plan: CourseLessonPlan,
  findings?: ValidationIssue[],
): Promise<{ document: LessonDocument; model: string; corrected: boolean }> {
  const base = courseLessonMessage(evidence);
  const first = findings && findings.length > 0 ? base + String.fromCharCode(10) + COURSE_LESSON_CORRECTION + describeIssues(findings) : base;

  const attempt = async (user: string): Promise<{ document: LessonDocument | null; errors: ValidationIssue[]; model: string; truncated: boolean }> => {
    const response = await completeJson(COURSE_DOCUMENT_SYSTEM, user, COURSE_DOCUMENT_SCHEMA, "lesson", MAX_DOCUMENT_TOKENS);
    let parsed: unknown;
    try {
      parsed = parseJson(response.content);
    } catch {
      return { document: null, errors: [{ path: "document", message: "the response was cut off or was not JSON" }], model: response.model, truncated: true };
    }
    const result = validateLessonDocument(normaliseDocument(parsed, plan), plan.id, grounding);
    return result.ok
      ? { document: result.document, errors: [], model: response.model, truncated: false }
      : { document: null, errors: result.errors, model: response.model, truncated: false };
  };

  let result = await attempt(first);
  if (result.document) return { document: result.document, model: result.model, corrected: findings !== undefined && findings.length > 0 };
  const followUp = result.truncated
    ? "Your previous answer was cut off. Return a shorter document: shorter introduction and technical paragraphs, 3 objectives, 2 claims, 2 review questions, 1 exercise."
    : COURSE_LESSON_CORRECTION + describeIssues(result.errors);
  result = await attempt(base + " " + followUp);
  if (result.document) return { document: result.document, model: result.model, corrected: true };
  throw new Error(result.truncated ? "the lesson document was cut off twice" : "the lesson document failed validation after correction: " + describeIssues(result.errors));
}

export async function generateLessonScene(
  evidence: LessonEvidence,
  grounding: CourseGrounding,
  plan: CourseLessonPlan,
  document: LessonDocument,
  findings?: ValidationIssue[],
): Promise<{ scene: LessonScene; model: string; corrected: boolean }> {
  const base = courseSceneMessage(evidence, document);
  const first = findings && findings.length > 0 ? `${base}

${COURSE_LESSON_CORRECTION}${describeIssues(findings)}` : base;

  const attempt = async (user: string): Promise<{ scene: LessonScene | null; errors: ValidationIssue[]; model: string; truncated: boolean }> => {
    const response = await completeJson(COURSE_SCENE_SYSTEM, user, COURSE_SCENE_SCHEMA, "lesson", MAX_SCENE_TOKENS);
    let parsed: unknown;
    try {
      parsed = parseJson(response.content);
    } catch {
      return { scene: null, errors: [{ path: "scene", message: "the response was cut off or was not JSON" }], model: response.model, truncated: true };
    }
    const result = validateLessonScene(cleanScene(normaliseScene(parsed, plan, document)), plan.id, grounding);
    return result.ok
      ? { scene: result.scene, errors: [], model: response.model, truncated: false }
      : { scene: null, errors: result.errors, model: response.model, truncated: false };
  };

  let result = await attempt(first);
  if (result.scene) return { scene: result.scene, model: result.model, corrected: findings !== undefined && findings.length > 0 };

  const followUp = result.truncated
    ? "Your previous answer was cut off. Return a compact scene: 3 nodes, 3 steps, 1 to 2 short actions per step, short sentences."
    : COURSE_LESSON_CORRECTION + describeIssues(result.errors);
  result = await attempt(base + " " + followUp);
  if (result.scene) return { scene: result.scene, model: result.model, corrected: true };
  throw new Error(
    result.truncated ? "the lesson scene was cut off twice" : `the lesson scene failed validation after correction: ${describeIssues(result.errors)}`,
  );
}

export type LessonGeneration = { lesson: CourseLesson; model: string; corrected: boolean };

export async function generateLesson(
  evidence: LessonEvidence,
  grounding: CourseGrounding,
  plan: CourseLessonPlan,
): Promise<LessonGeneration> {
  const document = await generateLessonDocument(evidence, grounding, plan);
  const scene = await generateLessonScene(evidence, grounding, plan, document.document);
  const merged = validateCourseLesson(
    { ...document.document, version: COURSE_SCHEMA_VERSION, id: plan.id, scene: scene.scene },
    plan.id,
    grounding,
  );
  if (!merged.ok) throw new Error(`the lesson failed validation: ${describeIssues(merged.errors)}`);
  return { lesson: merged.lesson, model: scene.model, corrected: document.corrected || scene.corrected };
}

/** Regenerate only the document (claims) after verification findings, keeping the scene. */
export async function correctLessonDocument(
  evidence: LessonEvidence,
  grounding: CourseGrounding,
  plan: CourseLessonPlan,
  lesson: CourseLesson,
  findings: ClaimFinding[],
): Promise<{ lesson: CourseLesson; model: string }> {
  const issues = findings.map((finding) => ({ path: "claims", message: `"${finding.claim}" — ${finding.reason}` }));
  const document = await generateLessonDocument(evidence, grounding, plan, issues);
  const merged = validateCourseLesson(
    { ...document.document, version: COURSE_SCHEMA_VERSION, id: plan.id, scene: lesson.scene },
    plan.id,
    grounding,
  );
  if (!merged.ok) throw new Error(`the corrected lesson failed validation: ${describeIssues(merged.errors)}`);
  return { lesson: merged.lesson, model: document.model };
}

export type ClaimFinding = { claim: string; reason: string };

/** The verification stage: check every "static" claim against the same evidence. */
export async function verifyLessonClaims(evidence: LessonEvidence, lesson: CourseLesson): Promise<ClaimFinding[]> {
  const response = await completeJson(
    COURSE_VERIFY_SYSTEM,
    courseVerifyMessage(evidence, lesson),
    COURSE_VERIFY_SCHEMA,
    "verify",
    2_000,
  );
  const parsed = parseJson(response.content);
  if (!isRecord(parsed) || !Array.isArray(parsed.unsupported)) {
    throw new Error("the claim verifier returned an unexpected shape");
  }
  const findings: ClaimFinding[] = [];
  for (const entry of parsed.unsupported) {
    if (isRecord(entry) && typeof entry.claim === "string" && typeof entry.reason === "string") {
      findings.push({ claim: entry.claim, reason: entry.reason });
    }
  }
  return findings;
}

/** Attach hash-verified source text for the lesson's code pane. */
export async function attachCodeSource(
  db: Db,
  structure: { repository: { owner: string; name: string }; commitSha: string },
  analysisId: string,
  lesson: CourseLesson,
): Promise<CourseLesson> {
  const path = lesson.sources[0]?.path ?? lesson.scene.code?.path;
  if (!path) return lesson;
  const file = await db.from("files").select("hash").eq("analysis_id", analysisId).eq("path", path).maybeSingle();
  if (file.error || !file.data || typeof file.data.hash !== "string") return lesson;
  try {
    const text = await sourceAtCommit(structure.repository, structure.commitSha, path, file.data.hash);
    const lines = text.split("\n");
    const source = lines.length > 400 ? lines.slice(0, 400).join("\n") : text;
    const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    return {
      ...lesson,
      scene: {
        ...lesson.scene,
        code: { path, language: extension || "text", source },
      },
    };
  } catch {
    // A file that has changed since indexing is not quoted; the lesson stands
    // without the code pane.
    return lesson;
  }
}
