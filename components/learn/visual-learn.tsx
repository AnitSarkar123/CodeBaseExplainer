"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { LessonPlayer, type LessonEntry, type PendingLesson } from "@/components/lesson/lesson-player";
import { SAMPLE_LESSONS } from "@/lib/lesson/samples";
import { lessonForFile } from "@/lib/workspace/links";
import { useCourse, type CourseLessonRow } from "./use-course";

// The Learn tab for one analysis: the repo's generated course (outline
// planning + per-lesson generation by the worker) plus the authored sample
// scenes. Every entry is played by the same declarative scene player.

const MODES = [
  { id: "standard", label: "Standard" },
  { id: "deep", label: "Deep" },
  { id: "exhaustive", label: "Exhaustive" },
] as const;

type RunMode = (typeof MODES)[number]["id"];

function hasContent(row: CourseLessonRow): row is CourseLessonRow & { content: NonNullable<CourseLessonRow["content"]> } {
  return row.content !== null;
}

export function VisualLearn({ analysisId }: { analysisId: string }) {
  const { data, error, starting, start } = useCourse(analysisId);
  const [mode, setMode] = useState<RunMode>("deep");
  const params = useSearchParams();
  const requestedLesson = params.get("lesson");
  const requestedFile = params.get("file") ?? "";
  const initialLessonId = useMemo(() => {
    if (requestedLesson) return requestedLesson;
    if (requestedFile !== "") return lessonForFile(data?.outline ?? null, requestedFile)?.id ?? null;
    return null;
  }, [requestedLesson, requestedFile, data]);

  const entries = useMemo<LessonEntry[]>(() => {
    const repo = (data?.lessons ?? []).filter(hasContent).map((row) => ({
      scene: row.content.scene,
      origin: "repo" as const,
      course: row.content,
    }));
    return [...repo, ...SAMPLE_LESSONS.map((scene) => ({ scene, origin: "sample" as const }))];
  }, [data]);

  const lessons = useMemo(() => data?.lessons ?? [], [data]);
  const ready = lessons.filter((row) => row.content !== null).length;
  const jobs = useMemo(() => data?.jobs ?? [], [data]);
  const outlineActive = jobs.some((job) => job.stage === "outline");
  const lessonJobs = jobs.filter((job) => job.stage === "lesson").length;
  const writingLesson = lessonJobs === 1 ? jobs.find((job) => job.stage === "lesson")?.lessonId : null;
  const busyLessonIds = jobs.filter((job) => job.stage === "lesson" && job.lessonId !== null).map((job) => job.lessonId as string);

  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const chapter of data?.outline?.modules ?? []) {
      for (const lesson of chapter.lessons) map.set(lesson.id, lesson.title);
    }
    return map;
  }, [data]);

  const pendingLessons = useMemo<PendingLesson[]>(
    () => lessons.filter((row) => row.content === null).map((row) => ({ id: row.lessonId, title: titles.get(row.lessonId) ?? row.lessonId, status: row.status })),
    [lessons, titles],
  );

  const actions = (
    <span className="flex items-center gap-1.5">
      {error && (
        <span role="alert" title={error} className="max-w-40 truncate text-[0.65rem] text-fg-muted">
          {error}
        </span>
      )}
      {outlineActive ? (
        <span className="font-mono text-[0.65rem] text-accent" role="status">
          Planning the course…
        </span>
      ) : lessonJobs > 0 ? (
        <span className="font-mono text-[0.65rem] text-accent" role="status">
          {writingLesson ? "Writing next lesson…" : `Writing ${lessonJobs} lessons…`} {ready}/{lessons.length}
        </span>
      ) : (
        <>
          {lessons.length > 0 && (
            <span className="hidden font-mono text-[0.65rem] text-fg-muted sm:inline">
              {ready}/{lessons.length} lessons
            </span>
          )}
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as RunMode)}
            aria-label="Course depth"
            className="rounded border border-line bg-surface px-1 py-0.5 text-[0.65rem] text-fg-muted outline-none focus:border-accent"
          >
            {MODES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void start({ mode })}
            disabled={starting || lessons.length > 0 && !data?.outline}
            title="Plan the course from the stored structure; the worker then writes each lesson"
            className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-fg-muted hover:bg-raised disabled:opacity-40"
          >
            {starting ? "Starting…" : lessons.length > 0 ? "Regenerate course" : "Generate course"}
          </button>
        </>
      )}
    </span>
  );

  return (
    <LessonPlayer
      analysisId={analysisId}
      initialLessonId={initialLessonId ?? undefined}
      outline={data?.outline ?? null}
      entries={entries}
      headerActions={actions}
      pendingLessons={pendingLessons}
      busyLessonIds={busyLessonIds}
      onGenerateLesson={(lessonId) => void start({ lessonId })}
    />
  );
}
