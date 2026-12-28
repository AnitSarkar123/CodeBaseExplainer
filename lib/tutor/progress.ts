import { defaultProgress, TUTOR_LEVELS, type TutorLevel, type TutorProgress } from "./schema.ts";

// Progress storage shape and the merge rules for one patch. Kept separate from
// the route so the merge logic is unit-testable.

export type ProgressPatch = {
  level?: TutorLevel;
  complete?: string;
  uncomplete?: string;
  bookmark?: string;
  unbookmark?: string;
  quiz?: { lessonId: string; concept: string; correct: boolean };
  resolveWeak?: string;
};

const MAX_HISTORY = 200;

export function isTutorLevel(value: unknown): value is TutorLevel {
  return typeof value === "string" && (TUTOR_LEVELS as readonly string[]).includes(value);
}

export function applyProgressPatch(current: TutorProgress, patch: ProgressPatch): TutorProgress {
  const next: TutorProgress = {
    ...current,
    completedLessons: [...current.completedLessons],
    bookmarks: [...current.bookmarks],
    quizResults: [...current.quizResults],
    weakConcepts: [...current.weakConcepts],
  };

  if (patch.level && isTutorLevel(patch.level)) next.level = patch.level;
  if (patch.complete && !next.completedLessons.includes(patch.complete)) next.completedLessons.push(patch.complete);
  if (patch.uncomplete) next.completedLessons = next.completedLessons.filter((id) => id !== patch.uncomplete);
  if (patch.bookmark && !next.bookmarks.includes(patch.bookmark)) next.bookmarks.push(patch.bookmark);
  if (patch.unbookmark) next.bookmarks = next.bookmarks.filter((id) => id !== patch.unbookmark);
  if (patch.resolveWeak) next.weakConcepts = next.weakConcepts.filter((concept) => concept !== patch.resolveWeak);

  if (patch.quiz) {
    const { lessonId, concept, correct } = patch.quiz;
    next.quizResults.push({ lessonId, concept, correct, at: new Date().toISOString() });
    if (next.quizResults.length > MAX_HISTORY) next.quizResults = next.quizResults.slice(-MAX_HISTORY);
    if (correct) next.weakConcepts = next.weakConcepts.filter((entry) => entry !== concept);
    else if (!next.weakConcepts.includes(concept)) next.weakConcepts.push(concept);
  }

  next.updatedAt = new Date().toISOString();
  return next;
}

type Row = {
  level: string;
  completed_lessons: string[] | null;
  bookmarks: string[] | null;
  quiz_results: unknown;
  weak_concepts: string[] | null;
  updated_at: string | null;
};

export function rowToProgress(row: Row | null | undefined): TutorProgress {
  if (!row) return defaultProgress();
  const results = Array.isArray(row.quiz_results)
    ? (row.quiz_results as Array<{ lessonId?: unknown; concept?: unknown; correct?: unknown; at?: unknown }>)
        .filter((entry) => typeof entry.concept === "string" && typeof entry.correct === "boolean")
        .map((entry) => ({
          lessonId: typeof entry.lessonId === "string" ? entry.lessonId : "",
          concept: entry.concept as string,
          correct: entry.correct as boolean,
          at: typeof entry.at === "string" ? entry.at : "",
        }))
    : [];
  return {
    level: isTutorLevel(row.level) ? row.level : "beginner",
    completedLessons: row.completed_lessons ?? [],
    bookmarks: row.bookmarks ?? [],
    quizResults: results,
    weakConcepts: row.weak_concepts ?? [],
    updatedAt: row.updated_at ?? "",
  };
}
