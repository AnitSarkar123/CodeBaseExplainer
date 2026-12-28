import assert from "node:assert/strict";
import test from "node:test";

import type { CourseOutline } from "../course/schema.ts";
import { buildLearningPath, recommendPrerequisites } from "./path.ts";
import { applyProgressPatch, rowToProgress } from "./progress.ts";
import { defaultProgress, type TutorProgress } from "./schema.ts";
import { filterPayloadSources, parseJsonLoose, validateTutorPayload } from "./validate.ts";

test("parseJsonLoose accepts plain, fenced and prose-wrapped JSON", () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(parseJsonLoose('Here is the answer: {"a":3} — done'), { a: 3 });
  assert.throws(() => parseJsonLoose("not json at all"));
});

test("explain payloads are validated and sources normalised", () => {
  const good = validateTutorPayload(
    {
      title: "How it works",
      body: "A short explanation.",
      keyPoints: ["One point", "Another point"],
      sources: [{ path: "lib/a.ts", lines: [1, 4] }, { path: "lib/b.ts", lines: "bad" }, { path: 7 }],
      followUps: ["What next?"],
    },
    "explain",
  );
  assert.equal(good.ok, true);
  if (!good.ok || !("keyPoints" in good.payload)) return;
  assert.equal(good.payload.sources.length, 2);
  assert.deepEqual(good.payload.sources[0], { path: "lib/a.ts", lines: [1, 4] });

  const bad = validateTutorPayload({ title: "x", keyPoints: [], followUps: [] }, "explain");
  assert.equal(bad.ok, false);
});

test("compare payloads require both sides and their differences", () => {
  const ok = validateTutorPayload(
    { title: "DAG vs ADMG", left: "DAG", right: "ADMG", similarities: ["both graphs"], differences: ["ADMG has latents"], sources: [] },
    "compare",
  );
  assert.equal(ok.ok, true);
  const broken = validateTutorPayload({ title: "x", left: "DAG" }, "compare");
  assert.equal(broken.ok, false);
});

test("quiz payloads validate options, correct index and remediation", () => {
  const valid = validateTutorPayload(
    {
      title: "Check yourself",
      questions: [
        {
          id: "q1",
          question: "Which file defines query?",
          options: ["lib/db.ts", "lib/parse.ts", "app/page.tsx"],
          correct: 0,
          explanation: "query() is declared in lib/db.ts.",
          remediation: "Re-read the dependency graph around lib/db.ts.",
          concept: "symbol location",
          source: { path: "lib/db.ts" },
        },
      ],
    },
    "quiz",
  );
  assert.equal(valid.ok, true);
  if (valid.ok && "questions" in valid.payload) {
    assert.equal(valid.payload.questions[0].correct, 0);
    assert.equal(valid.payload.questions[0].concept, "symbol location");
  }

  const badIndex = validateTutorPayload(
    {
      title: "Check yourself",
      questions: [
        { id: "q1", question: "?", options: ["a", "b"], correct: 5, explanation: "e", remediation: "r", concept: "c" },
      ],
    },
    "quiz",
  );
  assert.equal(badIndex.ok, false);

  const missingRemediation = validateTutorPayload(
    {
      title: "Check yourself",
      questions: [{ id: "q1", question: "?", options: ["a", "b"], correct: 0, explanation: "e", concept: "c" }],
    },
    "quiz",
  );
  assert.equal(missingRemediation.ok, false);

  const tooMany = validateTutorPayload(
    {
      title: "x",
      questions: Array.from({ length: 6 }, (_, index) => ({
        id: `q${index}`,
        question: "?",
        options: ["a", "b"],
        correct: 0,
        explanation: "e",
        remediation: "r",
        concept: "c",
      })),
    },
    "quiz",
  );
  assert.equal(tooMany.ok, false);
});

test("non-quiz exercise tasks require a model answer", () => {
  const ok = validateTutorPayload(
    {
      title: "Predict",
      questions: [
        { id: "p1", question: "What does the call return?", answer: "42", explanation: "Because…", remediation: "Read foo().", concept: "return values" },
      ],
    },
    "predict",
  );
  assert.equal(ok.ok, true);
  if (ok.ok && "questions" in ok.payload) assert.equal(ok.payload.questions[0].kind, "predict");

  const missing = validateTutorPayload(
    { title: "Predict", questions: [{ id: "p1", question: "?", explanation: "e", remediation: "r", concept: "c" }] },
    "predict",
  );
  assert.equal(missing.ok, false);
});

test("sources not present in the repository are filtered out", () => {
  const known = new Set(["lib/a.ts"]);
  const payload = { title: "x", body: "b", keyPoints: ["k"], sources: [{ path: "lib/a.ts" }, { path: "ghost.ts" }], followUps: [] };
  const filtered = filterPayloadSources(payload, known);
  assert.equal("sources" in filtered ? filtered.sources.length : -1, 1);
});

function outline(): CourseOutline {
  return {
    version: 1,
    title: "Course",
    summary: "s",
    technologies: ["TypeScript"],
    modules: [
      {
        id: "m1",
        title: "Basics",
        summary: "s",
        lessons: [
          { id: "intro", title: "Introduction", subject: "introduction", summary: "s", difficulty: "introductory", scope: { dirs: [], files: [], symbols: [] }, prerequisites: [] },
          { id: "routes", title: "Routing flow", subject: "execution-flows", summary: "s", difficulty: "intermediate", scope: { dirs: [], files: [], symbols: [] }, prerequisites: ["intro"] },
          { id: "db", title: "Database access", subject: "database", summary: "s", difficulty: "advanced", scope: { dirs: [], files: [], symbols: [] }, prerequisites: ["routes"] },
        ],
      },
    ],
  };
}

test("learning path marks completed, review, next and blocked lessons", () => {
  const progress: TutorProgress = { ...defaultProgress(), completedLessons: ["intro"], weakConcepts: ["database"] };
  const path = buildLearningPath(outline(), progress);
  const byId = new Map(path.steps.map((step) => [step.lessonId, step]));
  assert.equal(byId.get("intro")?.status, "done");
  assert.equal(byId.get("db")?.status, "review", "weak concept pulls a lesson into review");
  assert.equal(byId.get("routes")?.status, "next");
  assert.ok(path.weakConcepts.includes("database"));
});

test("prerequisites list uncompleted prior lessons and weak concepts", () => {
  const progress: TutorProgress = { ...defaultProgress(), weakConcepts: ["routing"] };
  const result = recommendPrerequisites(outline(), progress, "db");
  assert.ok(result.missing.some((entry) => entry.lessonId === "routes" && /Database/.test(entry.reason)));
  assert.ok(result.missing.some((entry) => entry.concept === "routing"));
});

test("progress patches merge completions, bookmarks, levels and quiz outcomes", () => {
  let progress = defaultProgress();
  progress = applyProgressPatch(progress, { level: "advanced", complete: "intro", bookmark: "routes" });
  assert.equal(progress.level, "advanced");
  assert.deepEqual(progress.completedLessons, ["intro"]);
  assert.deepEqual(progress.bookmarks, ["routes"]);

  progress = applyProgressPatch(progress, { quiz: { lessonId: "intro", concept: "call graph", correct: false } });
  assert.deepEqual(progress.weakConcepts, ["call graph"]);
  assert.equal(progress.quizResults.length, 1);
  assert.equal(progress.quizResults[0].correct, false);

  progress = applyProgressPatch(progress, { quiz: { lessonId: "intro", concept: "call graph", correct: true } });
  assert.deepEqual(progress.weakConcepts, [], "a correct answer clears the weak concept");

  progress = applyProgressPatch(progress, { bookmark: "routes", unbookmark: "routes", uncomplete: "intro" });
  assert.deepEqual(progress.bookmarks, []);
  assert.deepEqual(progress.completedLessons, []);
});

test("rows from the database map back to a progress record", () => {
  assert.deepEqual(rowToProgress(null), defaultProgress());
  const mapped = rowToProgress({
    level: "intermediate",
    completed_lessons: ["a"],
    bookmarks: ["b"],
    quiz_results: [{ lessonId: "a", concept: "c", correct: true, at: "2026-01-01" }, { bad: true }],
    weak_concepts: ["d"],
    updated_at: "2026-01-01",
  });
  assert.equal(mapped.level, "intermediate");
  assert.deepEqual(mapped.completedLessons, ["a"]);
  assert.equal(mapped.quizResults.length, 1);
  assert.deepEqual(mapped.weakConcepts, ["d"]);
});
