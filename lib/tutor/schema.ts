export const TUTOR_LEVELS = ["beginner", "intermediate", "advanced"] as const;
export type TutorLevel = (typeof TUTOR_LEVELS)[number];

export const TUTOR_TASKS = ["explain", "compare", "quiz", "practice", "predict", "debug", "navigation"] as const;
export type TutorTask = (typeof TUTOR_TASKS)[number];

export const TUTOR_STYLES = ["standard", "alternative", "deeper"] as const;
export type TutorStyle = (typeof TUTOR_STYLES)[number];

export type TutorSource = { path: string; lines?: [number, number]; symbol?: string };

export type TutorContext = {
  lessonId?: string;
  lessonTitle?: string;
  subject?: string;
  stepTitle?: string;
  node?: { id: string; label: string; component: string; paths: string[] };
  edge?: { id: string; label?: string };
};

export type TutorQuestionKind = "quiz" | "practice" | "predict" | "debug" | "navigation";

export type TutorQuestion = {
  id: string;
  kind: TutorQuestionKind;
  question: string;
  options?: string[];
  correct?: number;
  /** Model answer or rubric for non-multiple-choice tasks. */
  answer?: string;
  explanation: string;
  /** What to revisit when the answer is wrong ("targeted remediation"). */
  remediation: string;
  /** Concept tag used for weak-concept tracking. */
  concept: string;
  source?: TutorSource;
};

export type TutorExplanation = {
  kind: "explanation";
  title: string;
  style: TutorStyle;
  body: string;
  keyPoints: string[];
  sources: TutorSource[];
  followUps: string[];
};

export type TutorComparison = {
  kind: "comparison";
  title: string;
  left: string;
  right: string;
  similarities: string[];
  differences: string[];
  sources: TutorSource[];
};

export type TutorQuestionsResult = {
  kind: "questions";
  title: string;
  task: "quiz" | "practice" | "predict" | "debug" | "navigation";
  questions: TutorQuestion[];
  sources: TutorSource[];
};

export type TutorPathStep = {
  lessonId: string;
  title: string;
  reason: string;
  status: "done" | "next" | "review" | "later";
};

export type TutorPathResult = {
  kind: "path";
  steps: TutorPathStep[];
  weakConcepts: string[];
};

export type TutorPrerequisitesResult = {
  kind: "prerequisites";
  missing: Array<{ concept: string; reason: string; lessonId?: string }>;
  sources: TutorSource[];
};

export type TutorResult =
  | TutorExplanation
  | TutorComparison
  | TutorQuestionsResult
  | TutorPathResult
  | TutorPrerequisitesResult;

export type TutorRequest = {
  analysisId: string;
  task: TutorTask;
  level: TutorLevel;
  style?: TutorStyle;
  conceptA?: string;
  conceptB?: string;
  context?: TutorContext;
  /** Current lesson id used for quiz result tracking. */
  lessonId?: string;
};

export type TutorProgress = {
  level: TutorLevel;
  completedLessons: string[];
  bookmarks: string[];
  quizResults: Array<{ lessonId: string; concept: string; correct: boolean; at: string }>;
  weakConcepts: string[];
  updatedAt: string;
};

export function defaultProgress(): TutorProgress {
  return { level: "beginner", completedLessons: [], bookmarks: [], quizResults: [], weakConcepts: [], updatedAt: "" };
}

export const TUTOR_LEVEL_LABEL: Record<TutorLevel, string> = {
  beginner: "Beginner",
  intermediate: "Intermediate",
  advanced: "Advanced",
};

export const TUTOR_TASK_LABEL: Record<TutorTask, string> = {
  explain: "Explain",
  compare: "Compare concepts",
  quiz: "Quiz",
  practice: "Practice exercise",
  predict: "Prediction question",
  debug: "Debugging exercise",
  navigation: "Source navigation challenge",
};
