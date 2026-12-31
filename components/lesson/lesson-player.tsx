"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import dynamic from "next/dynamic";

import { isTextEntry, shortcutFor } from "@/lib/lesson/a11y";
import { buildTimeline, frameAt } from "@/lib/lesson/engine";
import type { CourseLesson, CourseOutline } from "@/lib/course/schema";
import { TutorPanel } from "@/components/tutor/tutor-panel";
import { WorkspaceActions } from "@/components/workspace-actions";
import type { LessonScene } from "@/lib/lesson/schema";
import type { InputValue, SimFrame, SimulationSpec } from "@/lib/sim/schema";
import { runSimulation, type SimulationResult } from "@/lib/sim/run.ts";
import { simFrameToSceneFrame } from "@/lib/sim/frame.ts";
import { recordRecent } from "@/lib/workspace/history";
import { learnUrl } from "@/lib/workspace/links";
import { LessonStage, type Selection } from "./lesson-stage";
import { LessonStepPanel } from "./step-panel";
import { PlayerTransport } from "./player-transport";

// The declarative lesson player. Every lesson is a LessonScene (v1 schema):
// the same React tree plays repo-generated lessons and the authored samples.
// Time is the single source of truth — playback, seeking, speed and the rAF
// loop only move a number, and the engine derives the whole scene from it.

export type LessonEntry = { scene: LessonScene; origin: "repo" | "sample"; course?: CourseLesson };

/** A planned course lesson whose scene has not been generated yet. */
export type PendingLesson = { id: string; title: string; status: string };

const BASE_STEP_SECONDS = 5.2;

// The source pane pulls in the Shiki grammar on demand — a lesson without code
// (or before the pane scrolls in) never pays for it.
const LessonCode = dynamic(() => import("../learn/code-viewer").then((mod) => mod.LessonCode), {
  ssr: false,
  loading: () => <div className="h-full border-t border-line bg-surface" />,
});

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(prefers-reduced-motion: reduce)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    () => false,
  );
}

function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(min-width: 1024px)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(min-width: 1024px)").matches,
    () => false,
  );
}

function simDefaults(scene: LessonScene | undefined): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const input of scene?.simulation?.inputs ?? []) out[input.id] = input.default;
  return out;
}

function defaultParams(scene: LessonScene | undefined): Record<string, number> {
  const params: Record<string, number> = {};
  for (const param of scene?.parameters ?? []) params[param.id] = param.value;
  return params;
}

export function LessonPlayer({
  entries,
  headerActions,
  pendingLessons = [],
  busyLessonIds = [],
  onGenerateLesson,
  analysisId,
  initialLessonId,
  outline = null,
}: {
  entries: LessonEntry[];
  headerActions?: ReactNode;
  pendingLessons?: PendingLesson[];
  busyLessonIds?: string[];
  onGenerateLesson?: (lessonId: string) => void;
  analysisId?: string;
  initialLessonId?: string;
  outline?: CourseOutline | null;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const [activeId, setActiveId] = useState<string | null>(initialLessonId ?? null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [selection, setSelection] = useState<Selection>(null);
  const desktop = useIsDesktop();
  const [sidebarPreference, setSidebarPreference] = useState<boolean | null>(null);
  const sidebarOpen = sidebarPreference ?? desktop;
  const [search, setSearch] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [params, setParams] = useState<Record<string, number>>(() => defaultParams(entries[0]?.scene));
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [asideTab, setAsideTab] = useState<"lesson" | "tutor">("lesson");
  const [simInputs, setSimInputs] = useState<Record<string, InputValue>>(() => simDefaults(entries[0]?.scene));

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef(0);
  const playingRef = useRef(false);

  const activeEntry =
    (activeId ? entries.find((entry) => entry.scene.id === activeId) : undefined) ??
    (initialLessonId ? entries.find((entry) => entry.scene.id === initialLessonId) : undefined) ??
    entries[0];
  const lesson = activeEntry?.scene;

  const simResult = useMemo<SimulationResult | null>(
    () => (lesson?.simulation ? runSimulation(lesson.simulation, simInputs) : null),
    [lesson, simInputs],
  );
  const simFrames = simResult?.frames ?? null;
  const simIndex = simFrames ? Math.min(simFrames.length - 1, Math.max(0, Math.floor(time + 1e-9))) : 0;

  const timeline = useMemo(() => {
    if (simFrames) return { starts: simFrames.map((_, index) => index), durations: simFrames.map(() => 1), total: simFrames.length };
    return lesson ? buildTimeline(lesson) : { starts: [], durations: [], total: 0 };
  }, [lesson, simFrames]);
  const frame = useMemo(() => {
    if (!lesson) return null;
    if (simFrames && lesson.simulation) return simFrameToSceneFrame(lesson, lesson.simulation, simFrames[simIndex], simIndex);
    return frameAt(lesson, time, { reducedMotion });
  }, [lesson, time, reducedMotion, simFrames, simIndex]);
  const stepCount = simFrames ? simFrames.length : lesson?.steps.length ?? 1;

  const changeSimInput = useCallback((id: string, value: InputValue) => {
    setSimInputs((current) => ({ ...current, [id]: value }));
    setPlaying(false);
    timeRef.current = 0;
    setTime(0);
  }, []);

  useEffect(() => {
    timeRef.current = time;
  }, [time]);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  // Playback: one rAF loop advances the clock; the engine recomputes the frame.
  useEffect(() => {
    // The OS "reduce motion" preference does not gate a play the user asked
    // for — only the ambient animation. Play must always advance the clock.
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (!playingRef.current) return;
      const delta = Math.min(200, now - last) / 1000;
      last = now;
      let next = timeRef.current + (delta / BASE_STEP_SECONDS) * speed;
      if (next >= timeline.total) {
        next = timeline.total;
        timeRef.current = next;
        setTime(next);
        setPlaying(false);
        return;
      }
      timeRef.current = next;
      setTime(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, reducedMotion, speed, timeline.total]);

  useEffect(() => {
    if (!analysisId || !activeEntry) return;
    recordRecent({
      analysisId,
      kind: "lesson",
      id: activeEntry.scene.id,
      label: activeEntry.scene.title,
      href: learnUrl({ analysisId, lessonId: activeEntry.scene.id }),
      at: Date.now(),
    });
  }, [analysisId, activeEntry]);

  const selectLesson = useCallback(
    (scene: LessonScene) => {
      setActiveId(scene.id);
      timeRef.current = 0;
      setTime(0);
      setPlaying(false);
      setSelection(null);
      setParams(defaultParams(scene));
      setSimInputs(simDefaults(scene));
    },
    [],
  );

  const goToStep = useCallback(
    (index: number) => {
      if (!lesson) return;
      const bounded = Math.max(0, Math.min(timeline.starts.length - 1, index));
      setPlaying(false);
      timeRef.current = timeline.starts[bounded];
      setTime(timeline.starts[bounded]);
      setSelection(null);
    },
    [lesson, timeline],
  );

  const play = useCallback(() => {
    if (!lesson) return;
    if (playingRef.current) return;
    if (timeRef.current >= timeline.total - 1e-6) {
      timeRef.current = 0;
      setTime(0);
    }
    setPlaying(true);
  }, [lesson, timeline.total]);

  const pause = useCallback(() => setPlaying(false), []);

  const replay = useCallback(() => {
    if (!lesson || !frame) return;
    const start = timeline.starts[frame.stepIndex] ?? 0;
    timeRef.current = start;
    setTime(start);
    setPlaying(true);
  }, [lesson, frame, timeline]);

  const reset = useCallback(() => {
    setPlaying(false);
    setSelection(null);
    timeRef.current = 0;
    setTime(0);
  }, []);

  const scrub = useCallback(
    (value: number) => {
      setPlaying(false);
      const next = Math.min(Math.max(0, value), timeline.total);
      timeRef.current = next;
      setTime(next);
    },
    [timeline.total],
  );

  const toggleFullscreen = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.requestFullscreen?.();
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Global shortcuts come from the pure a11y map. Typing targets and focused
  // buttons keep their own keys.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (isTextEntry(target)) return;
      if (event.key === "Escape") {
        setSelection(null);
        return;
      }
      const command = shortcutFor(event.key);
      if (!command) return;
      if (command === "toggle-play" && target?.closest?.('button, a, [role="button"]')) return;
      event.preventDefault();
      switch (command) {
        case "next":
          if (frame) goToStep(frame.stepIndex + 1);
          break;
        case "prev":
          if (frame) goToStep(frame.stepIndex - 1);
          break;
        case "toggle-play":
          if (playingRef.current) pause();
          else play();
          break;
        case "replay":
          replay();
          break;
        case "fullscreen":
          toggleFullscreen();
          break;
        case "search":
          setSidebarPreference(true);
          searchRef.current?.focus();
          break;
        default:
          // zoom-in / zoom-out / fit are handled by the stage.
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [frame, goToStep, pause, play, replay, toggleFullscreen]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (needle === "") return entries;
    return entries.filter((entry) =>
      `${entry.scene.title} ${entry.scene.module} ${entry.scene.summary}`.toLowerCase().includes(needle),
    );
  }, [entries, search]);

  const groups = useMemo(() => {
    const repo = filtered.filter((entry) => entry.origin === "repo");
    const samples = filtered.filter((entry) => entry.origin === "sample");
    return [
      { label: "This repository", items: repo },
      { label: "Sample scenes", items: samples },
    ].filter((group) => group.items.length > 0);
  }, [filtered]);

  const pending = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle === "" ? pendingLessons : pendingLessons.filter((item) => item.title.toLowerCase().includes(needle));
  }, [pendingLessons, search]);

  if (!lesson || !frame) {
    return <div className="flex h-full items-center justify-center text-xs text-fg-muted">No scene to play.</div>;
  }

  const progressPct = timeline.total > 0 ? Math.round((time / timeline.total) * 100) : 0;
  const answerKey = `${lesson.id}:${frame.step.id}`;
  const answer = answers[answerKey] ?? null;
  const liveText = `Step ${frame.stepIndex + 1} of ${stepCount}: ${frame.step.title}`;

  const selectedNode = selection?.kind === "node" ? lesson.nodes.find((item) => item.id === selection.id) : undefined;
  const selectedEdge = selection?.kind === "edge" ? lesson.edges.find((item) => item.id === selection.id) : undefined;

  const simView = lesson.simulation && simResult && simFrames
    ? {
        spec: lesson.simulation as SimulationSpec,
        values: simResult.inputs,
        frame: simFrames[simIndex] as SimFrame,
        output: simResult.output,
        error: simResult.error,
        onChange: changeSimInput,
      }
    : null;

  const pendingList =
    pending.length === 0 ? null : (
      <div className="mb-2">
        <p className="px-2 pb-1 pt-1.5 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Not generated yet</p>
        <ul className="space-y-0.5">
          {pending.map((item) => {
            const busy = busyLessonIds.includes(item.id);
            return (
              <li key={item.id} className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate px-2 py-1 text-xs text-fg-muted">{item.title}</span>
                {onGenerateLesson && (
                  <button
                    type="button"
                    onClick={() => onGenerateLesson(item.id)}
                    disabled={busy}
                    title="Generate this lesson on demand"
                    aria-label={`Generate ${item.title}`}
                    className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[0.65rem] text-fg-muted hover:bg-raised disabled:opacity-40"
                  >
                    {busy ? "Writing…" : "Generate"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );

  return (
    <div
      ref={rootRef}
      className={`flex min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden bg-canvas text-fg ${fullscreen ? "h-screen w-screen" : "h-full"}`}
      data-lesson-player=""
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-surface px-2 text-xs">
        <button
          type="button"
          onClick={() => setSidebarPreference(!sidebarOpen)}
          aria-label={sidebarOpen ? "Collapse curriculum" : "Expand curriculum"}
          aria-expanded={sidebarOpen}
          title="Toggle curriculum"
          className="rounded border border-line px-1.5 py-0.5 hover:bg-raised"
        >
          ☰
        </button>
        <span className="font-semibold">Visual Learn</span>
        <span className="text-fg-muted">/</span>
        <span className="truncate text-fg-muted">{lesson.module}</span>
        <span className="hidden truncate font-mono text-[0.6875rem] text-fg-muted sm:inline">— {lesson.title}</span>

        <div className="ml-auto flex items-center gap-2">
          {headerActions}
          <span className="hidden font-mono text-[0.65rem] text-fg-muted md:inline">
            Step {frame.stepIndex + 1} of {lesson.steps.length}
          </span>
          <div
            className="h-1.5 w-24 overflow-hidden rounded bg-raised sm:w-36"
            role="progressbar"
            aria-label="Lesson progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
          >
            <div
              className="h-full bg-accent"
              style={{ width: `${progressPct}%`, transition: reducedMotion ? undefined : "width 140ms linear" }}
            />
          </div>
          <span className="font-mono text-[0.65rem] text-fg-muted">{progressPct}%</span>
        </div>
      </header>

      <div className="relative flex min-h-0 min-w-0 max-w-full flex-1">
        {sidebarOpen && (
          <aside className="absolute inset-y-0 left-0 z-20 flex w-64 shrink-0 flex-col border-r border-line bg-surface shadow-xl lg:static lg:z-auto lg:shadow-none">
            <div className="border-b border-line p-2">
              <input
                ref={searchRef}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search lessons (press /)"
                aria-label="Search lessons"
                className="w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[0.6875rem] outline-none placeholder:text-fg-muted focus:border-accent"
              />
            </div>
            <nav className="min-h-0 flex-1 overflow-y-auto p-1.5" aria-label="Curriculum">
              {groups.length === 0 && <p className="px-2 py-2 text-xs text-fg-muted">No lessons match “{search}”.</p>}
              {groups.map((group) => (
                <div key={group.label} className="mb-2">
                  <p className="px-2 pb-1 pt-1.5 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">
                    {group.label}
                  </p>
                  <ul className="space-y-0.5">
                    {group.items.map((entry) => {
                      const active = entry.scene.id === lesson.id;
                      const busy = busyLessonIds.includes(entry.scene.id);
                      return (
                        <li key={entry.scene.id} className="flex items-start gap-0.5">
                          <button
                            type="button"
                            onClick={() => selectLesson(entry.scene)}
                            aria-current={active ? "true" : undefined}
                            className={`min-w-0 flex-1 rounded px-2 py-1.5 text-left hover:bg-raised ${active ? "bg-raised" : ""}`}
                          >
                            <span className="flex items-baseline gap-1.5">
                              <span className="w-2 shrink-0 text-center font-mono text-[0.65rem] text-accent">
                                {active ? "▶" : "·"}
                              </span>
                              <span className={`truncate text-xs ${active ? "text-fg" : "text-fg-muted"}`}>{entry.scene.title}</span>
                            </span>
                            <span className="block pl-3.5 font-mono text-[0.625rem] text-fg-muted">
                              {entry.scene.steps.length} steps · {entry.scene.minutes ?? 4} min
                            </span>
                          </button>
                          {entry.origin === "repo" && onGenerateLesson && (
                            <button
                              type="button"
                              onClick={() => onGenerateLesson(entry.scene.id)}
                              disabled={busy}
                              title="Regenerate this lesson (document + scene + verification)"
                              aria-label={`Regenerate ${entry.scene.title}`}
                              className="mt-1 shrink-0 rounded border border-line px-1 py-0.5 font-mono text-[0.65rem] text-fg-muted hover:bg-raised disabled:opacity-40"
                            >
                              {busy ? "…" : "↻"}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {group.label === "This repository" && pendingList}
                </div>
              ))}
              {groups.every((group) => group.label !== "This repository") && pendingList}
            </nav>
            <div className="border-t border-line px-3 py-2 text-[0.65rem] leading-relaxed text-fg-muted">
              ← → steps · Space play · R replay · F fullscreen · 0 fit
            </div>
          </aside>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">
            <div className="flex min-h-[45vh] min-w-0 flex-1 flex-col xl:min-h-0">
              <div className="relative min-h-0 flex-1">
                <LessonStage
                  lesson={lesson}
                  frame={frame}
                  selection={selection}
                  onSelect={setSelection}
                  reducedMotion={reducedMotion}
                />
              </div>
              <PlayerTransport
                stepIndex={frame.stepIndex}
                stepCount={stepCount}
                time={time}
                total={timeline.total}
                playing={playing}
                speed={speed}
                onPrev={() => goToStep(frame.stepIndex - 1)}
                onNext={() => goToStep(frame.stepIndex + 1)}
                onPlay={play}
                onPause={pause}
                onReplay={replay}
                onReset={reset}
                onScrub={scrub}
                onSpeed={setSpeed}
                fullscreen={fullscreen}
                onToggleFullscreen={toggleFullscreen}
              />
            </div>

            <aside className="flex min-h-0 w-full min-w-0 max-w-full shrink-0 flex-col border-t border-line bg-surface xl:w-[23rem] xl:border-l xl:border-t-0">
              <div className="flex shrink-0 border-b border-line" role="tablist" aria-label="Lesson panel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={asideTab === "lesson"}
                  onClick={() => setAsideTab("lesson")}
                  className={`px-3 py-1 font-mono text-[0.65rem] uppercase tracking-wider ${asideTab === "lesson" ? "border-b-2 border-accent text-fg" : "text-fg-muted hover:text-fg"}`}
                >
                  Lesson
                </button>
                {analysisId && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={asideTab === "tutor"}
                    onClick={() => setAsideTab("tutor")}
                    className={`px-3 py-1 font-mono text-[0.65rem] uppercase tracking-wider ${asideTab === "tutor" ? "border-b-2 border-accent text-fg" : "text-fg-muted hover:text-fg"}`}
                  >
                    Tutor
                  </button>
                )}
              </div>
              {analysisId && (
                <div className="border-b border-line px-2 py-1">
                  <WorkspaceActions
                    target={{ analysisId, path: selectedNode?.paths?.[0] ?? lesson.code?.path, lessonId: lesson.id }}
                    outline={outline}
                  />
                </div>
              )}
              {asideTab === "tutor" && analysisId ? (
                <TutorPanel
                  analysisId={analysisId}
                  lessonId={lesson.id}
                  lessonTitle={activeEntry?.course?.title ?? lesson.title}
                  subject={activeEntry?.course?.subject}
                  stepTitle={frame.step.title}
                  node={selectedNode ? { id: selectedNode.id, label: selectedNode.label, component: selectedNode.component, paths: selectedNode.paths ?? [] } : null}
                  edge={selectedEdge ? { id: selectedEdge.id, label: selectedEdge.label } : null}
                />
              ) : (
              <LessonStepPanel
                lesson={lesson}
                frame={frame}
                course={activeEntry?.course ?? null}
                sim={simView}
                stepCount={stepCount}
                params={params}
                onParam={(id, value) => setParams((current) => ({ ...current, [id]: value }))}
                selection={selection}
                answer={answer}
                onAnswer={(index) => setAnswers((current) => ({ ...current, [answerKey]: index }))}
              />
              )}
              {lesson.code && (
                <div className="h-52 shrink-0">
                  <LessonCode
                    source={lesson.code.source}
                    path={lesson.code.path}
                    language={lesson.code.language}
                    highlight={frame.source?.lines ?? [1, 1]}
                    reducedMotion={reducedMotion}
                  />
                </div>
              )}
            </aside>
          </div>
        </div>
      </div>

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {liveText}
      </p>
    </div>
  );
}
