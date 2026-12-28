import type { LessonScene } from "../lesson/schema.ts";

// The course schema (v1): a repository-specific outline of modules and lessons,
// and the full lesson documents built around a validated v1 LessonScene.
// Everything is plain JSON validated at runtime before the engine or the
// database ever sees it.

export const COURSE_SCHEMA_VERSION = 1;

export const COURSE_SUBJECTS = [
  "introduction",
  "prerequisites",
  "architecture",
  "initialization",
  "abstractions",
  "files",
  "functions-and-classes",
  "design-patterns",
  "execution-flows",
  "api-lifecycle",
  "database",
  "data-structures",
  "algorithms",
  "math",
  "ml-pipelines",
  "concurrency",
  "error-handling",
  "testing",
  "extension-points",
  "contribution",
] as const;

export type CourseSubject = (typeof COURSE_SUBJECTS)[number];

export const DIFFICULTIES = ["introductory", "intermediate", "advanced"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const CLAIM_BASES = ["static", "runtime", "simplified"] as const;
/** static = proven by the parsed graph; runtime = possible execution; simplified = teaching model. */
export type ClaimBasis = (typeof CLAIM_BASES)[number];

export type LessonScope = {
  /** Subsystem directories the lesson is anchored on. */
  dirs: string[];
  files: string[];
  symbols: string[];
};

export type LessonExercise = {
  question: string;
  options: string[];
  correct: number;
  explanation: string;
};

export type CourseLessonPlan = {
  id: string;
  title: string;
  subject: CourseSubject;
  summary: string;
  difficulty: Difficulty;
  scope: LessonScope;
  /** Lesson ids inside this course that should be understood first. */
  prerequisites: string[];
};

export type CourseModulePlan = {
  id: string;
  title: string;
  summary: string;
  lessons: CourseLessonPlan[];
};

export type CourseOutline = {
  version: typeof COURSE_SCHEMA_VERSION;
  title: string;
  summary: string;
  technologies: string[];
  modules: CourseModulePlan[];
};

export type CourseClaim = { text: string; basis: ClaimBasis };

export type CourseMisconception = { misconception: string; correction: string };

export type CourseReviewQuestion = { question: string; answer: string };

export type CourseSourceRef = { path: string; lines?: [number, number]; symbol?: string };

export type CourseLesson = {
  version: typeof COURSE_SCHEMA_VERSION;
  id: string;
  title: string;
  subject: CourseSubject;
  difficulty: Difficulty;
  summary: string;
  objectives: string[];
  prerequisites: string[];
  /** The intuitive explanation, before any technical detail. */
  introduction: string;
  /** The precise technical explanation. */
  technical: string;
  claims: CourseClaim[];
  misconceptions: CourseMisconception[];
  review: CourseReviewQuestion[];
  exercises: LessonExercise[];
  sources: CourseSourceRef[];
  scene: LessonScene;
};

/** Everything a course job needs to know about the stored analysis. */
export type CourseGrounding = {
  files: ReadonlySet<string>;
  symbols: ReadonlySet<string>;
  /** Import edges by path: "from\0to" is present when the parser resolved one. */
  edges: ReadonlySet<string>;
  /** Symbols per file: "file\0symbol". */
  fileSymbols: ReadonlySet<string>;
};

export function edgeKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

export function symbolKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}
