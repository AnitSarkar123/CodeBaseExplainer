"use client";

import { useState } from "react";

import type { CourseLesson } from "@/lib/course/schema";

// The course metadata for one lesson: objectives, prerequisites, the technical
// explanation, labelled claims, misconceptions, review questions and the
// interactive exercises. The scene panel below it handles the live walkthrough.

const BASIS_LABEL: Record<string, string> = {
  static: "statically verified",
  runtime: "possible runtime path",
  simplified: "simplified model",
};

function Panel({ title, children, open = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="rounded border border-line bg-surface">
      <summary className="cursor-pointer select-none px-2 py-1 font-mono text-[0.65rem] uppercase tracking-wider text-fg-muted">
        {title}
      </summary>
      <div className="border-t border-line px-2 py-1.5 text-[0.75rem] leading-relaxed">{children}</div>
    </details>
  );
}

export function CourseNotes({ course }: { course: CourseLesson }) {
  const [answers, setAnswers] = useState<Record<number, number>>({});

  return (
    <div className="mb-3 space-y-1.5 border-b border-line pb-3">
      <p className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">
        {course.subject.replace(/-/g, " ")} · {course.difficulty}
      </p>
      <h3 className="text-[0.8125rem] font-semibold leading-snug">{course.title}</h3>
      <p className="text-[0.75rem] leading-relaxed text-fg-muted">{course.summary}</p>

      <Panel title={`Objectives (${course.objectives.length})`} open>
        <ul className="list-disc space-y-0.5 pl-4">
          {course.objectives.map((objective, index) => (
            <li key={index}>{objective}</li>
          ))}
        </ul>
        {course.prerequisites.length > 0 && (
          <>
            <p className="mt-2 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Prerequisites</p>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-fg-muted">
              {course.prerequisites.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </>
        )}
      </Panel>

      <Panel title="Before the details">
        <p className="whitespace-pre-line">{course.introduction}</p>
      </Panel>

      <Panel title="Technical explanation">
        <p className="whitespace-pre-line">{course.technical}</p>
        <ul className="mt-2 space-y-1">
          {course.claims.map((claim, index) => (
            <li key={index} className="flex items-start gap-1.5">
              <span className="mt-0.5 shrink-0 rounded border border-line px-1 font-mono text-[0.6rem] text-fg-muted">
                {BASIS_LABEL[claim.basis] ?? claim.basis}
              </span>
              <span>{claim.text}</span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Common misconceptions">
        <ul className="space-y-1.5">
          {course.misconceptions.map((item, index) => (
            <li key={index}>
              <p className="text-fg-muted line-through decoration-fg-muted/50">{item.misconception}</p>
              <p>{item.correction}</p>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={`Review (${course.review.length})`}>
        <ol className="space-y-1.5">
          {course.review.map((item, index) => (
            <li key={index}>
              <p className="font-medium">{item.question}</p>
              <details className="mt-0.5">
                <summary className="cursor-pointer text-[0.7rem] text-fg-muted">Show answer</summary>
                <p className="mt-0.5">{item.answer}</p>
              </details>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel title={`Exercises (${course.exercises.length})`}>
        <ol className="space-y-2">
          {course.exercises.map((exercise, exerciseIndex) => {
            const chosen = answers[exerciseIndex];
            return (
              <li key={exerciseIndex}>
                <p className="font-medium">{exercise.question}</p>
                <div className="mt-1 space-y-1">
                  {exercise.options.map((option, optionIndex) => {
                    const selected = chosen === optionIndex;
                    const correct = optionIndex === exercise.correct;
                    return (
                      <button
                        key={optionIndex}
                        type="button"
                        onClick={() => setAnswers((current) => ({ ...current, [exerciseIndex]: optionIndex }))}
                        aria-pressed={selected}
                        className={`block w-full rounded border px-2 py-1 text-left hover:bg-raised ${
                          chosen !== undefined && correct
                            ? "border-accent text-accent"
                            : selected
                              ? "border-line bg-raised"
                              : "border-line"
                        }`}
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
                {chosen !== undefined && (
                  <p className="mt-1 text-fg-muted">
                    {chosen === exercise.correct ? "Correct. " : "Not quite. "}
                    {exercise.explanation}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      </Panel>
    </div>
  );
}
