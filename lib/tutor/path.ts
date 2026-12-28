import type { CourseOutline } from "../course/schema.ts";
import type { TutorPathResult, TutorPathStep, TutorPrerequisitesResult, TutorProgress } from "./schema.ts";

// Deterministic learning-path and prerequisite logic: computed from the
// course outline plus the learner's own progress and quiz weaknesses, so the
// same inputs always give the same recommendations (no model call needed).

export function buildLearningPath(outline: CourseOutline, progress: TutorProgress): TutorPathResult {
  const completed = new Set(progress.completedLessons);
  const weak = progress.weakConcepts.map((concept) => concept.toLowerCase());
  const steps: TutorPathStep[] = [];
  const satisfied = new Set<string>();
  let nextAssigned = false;

  for (const chapter of outline.modules) {
    for (const lesson of chapter.lessons) {
      const label = `${lesson.title} ${lesson.subject}`.toLowerCase();
      const isDone = completed.has(lesson.id) || satisfied.has(lesson.id);
      const prerequisites = lesson.prerequisites.filter((id) => !completed.has(id) && !satisfied.has(id));
      const weakMatch = weak.find((concept) => label.includes(concept));

      let status: TutorPathStep["status"];
      let reason: string;
      if (isDone) {
        status = "done";
        reason = "Already completed.";
      } else if (weakMatch) {
        status = "review";
        reason = `Targeted review — your recent answers showed a gap around "${weakMatch}".`;
      } else if (prerequisites.length > 0) {
        status = "later";
        reason = `Finish ${prerequisites.join(", ")} first.`;
      } else if (!nextAssigned) {
        status = "next";
        reason = "The next lesson in sequence for this course.";
        nextAssigned = true;
      } else {
        status = "later";
        reason = "Continue here after the current step.";
      }
      satisfied.add(lesson.id);
      steps.push({ lessonId: lesson.id, title: lesson.title, reason, status });
    }
  }

  return { kind: "path", steps, weakConcepts: progress.weakConcepts };
}

export function recommendPrerequisites(outline: CourseOutline, progress: TutorProgress, lessonId: string | null): TutorPrerequisitesResult {
  const completed = new Set(progress.completedLessons);
  const byId = new Map(outline.modules.flatMap((chapter) => chapter.lessons.map((lesson) => [lesson.id, lesson] as const)));
  const missing: TutorPrerequisitesResult["missing"] = [];

  if (lessonId && byId.has(lessonId)) {
    const lesson = byId.get(lessonId);
    for (const id of lesson?.prerequisites ?? []) {
      if (completed.has(id)) continue;
      const prerequisite = byId.get(id);
      missing.push({
        lessonId: id,
        concept: prerequisite?.title ?? id,
        reason: `Required before "${lesson?.title ?? lessonId}" — complete that lesson first.`,
      });
    }
  }

  for (const concept of progress.weakConcepts) {
    if (missing.some((entry) => entry.concept === concept)) continue;
    const match = [...byId.values()].find((lesson) => `${lesson.title} ${lesson.subject}`.toLowerCase().includes(concept.toLowerCase()));
    missing.push({
      lessonId: match?.id,
      concept,
      reason: "Recent quiz answers showed a gap here — revisit or redo the related lesson. Choose the better of the two on the next page if needed.",
    });
  }

  return { kind: "prerequisites", missing, sources: [] };
}
