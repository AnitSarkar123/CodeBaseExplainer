"use client";

import { describeFrame, formatValue } from "@/lib/lesson/a11y";
import type { SceneFrame } from "@/lib/lesson/engine";
import { interpolate } from "@/lib/lesson/engine";
import type { CourseLesson } from "@/lib/course/schema";
import type { LessonNode, LessonScene } from "@/lib/lesson/schema";
import { CourseNotes } from "./course-notes";
import { SimPanel, type SimView } from "./sim-panel";
import type { Selection } from "./lesson-stage";

// The explanatory side panel: step narration, live variables, call stack,
// object/transform inspectors, assessment, interactive parameters and the
// details of whichever component the reader selected.

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-3 first:mt-0">
      <h3 className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">{title}</h3>
      <div className="mt-1">{children}</div>
    </section>
  );
}

function Value({ value }: { value: unknown }) {
  return <span className="break-all font-mono text-[0.75rem]">{formatValue(value)}</span>;
}

export function LessonStepPanel({
  lesson,
  frame,
  params,
  onParam,
  selection,
  answer,
  onAnswer,
  course = null,
  sim = null,
  stepCount,
}: {
  lesson: LessonScene;
  frame: SceneFrame;
  params: Record<string, number>;
  onParam: (id: string, value: number) => void;
  selection: Selection;
  answer: number | null;
  onAnswer: (index: number) => void;
  course?: CourseLesson | null;
  sim?: SimView | null;
  stepCount?: number;
}) {
  const step = frame.step;
  const body = interpolate(step.body, params);
  const insight = step.insight ? interpolate(step.insight, params) : null;

  const selectedNode: LessonNode | null =
    selection?.kind === "node" ? lesson.nodes.find((node) => node.id === selection.id) ?? null : null;
  const selectedEdge =
    selection?.kind === "edge" ? lesson.edges.find((edge) => edge.id === selection.id) ?? null : null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {course && <CourseNotes course={course} />}
      {sim && <SimPanel view={sim} />}
      <p className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">
        Step {frame.stepIndex + 1} / {stepCount ?? lesson.steps.length}
      </p>
      <h2 className="mt-1 text-[0.9375rem] font-semibold leading-snug">{interpolate(step.title, params)}</h2>
      <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-fg">{body}</p>

      {insight && (
        <div className="mt-3 rounded border-l-2 border-accent bg-raised/60 px-2.5 py-2">
          <p className="font-mono text-[0.625rem] uppercase tracking-wider text-accent">Key idea</p>
          <p className="mt-0.5 text-[0.8125rem] leading-relaxed">{insight}</p>
        </div>
      )}

      {frame.notes.length > 0 && (
        <Section title="Timeline notes">
          <ul className="space-y-1 text-[0.75rem] leading-relaxed text-fg-muted">
            {frame.notes.map((note, index) => (
              <li key={index}>{interpolate(note, params)}</li>
            ))}
          </ul>
        </Section>
      )}

      {(frame.branch || frame.loop) && (
        <Section title="Flow">
          <div className="flex flex-wrap gap-1.5">
            {frame.branch && (
              <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[0.6875rem]">
                if <span className="text-fg">{frame.branch.condition}</span> → {frame.branch.taken ? "true" : "false"}
              </span>
            )}
            {frame.loop && (
              <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[0.6875rem]">
                {frame.loop.label ?? "iteration"} {frame.loop.iteration}
                {frame.loop.of !== undefined ? ` / ${frame.loop.of}` : ""}
              </span>
            )}
          </div>
        </Section>
      )}

      {frame.variables.length > 0 && (
        <Section title="Variables">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[0.75rem]">
            {frame.variables.map((entry) => (
              <div key={entry.name} className="contents">
                <dt className="font-mono text-fg-muted">{entry.name}</dt>
                <dd>
                  <Value value={entry.value} />
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {frame.object && (
        <Section title="Object">
          <div className="rounded border border-line bg-surface p-2">
            <p className="font-mono text-[0.75rem] font-semibold">{frame.object.title}</p>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[0.75rem]">
              {frame.object.fields.map((field) => (
                <div key={field.name} className="contents">
                  <dt className="font-mono text-fg-muted">
                    {field.name}
                    {field.type ? <span className="text-fg-muted/70"> : {field.type}</span> : null}
                  </dt>
                  <dd>
                    <Value value={field.value} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </Section>
      )}

      {frame.transform && (
        <Section title="Transformation">
          <div className="rounded border border-line bg-surface p-2 text-[0.75rem]">
            <p className="font-mono text-fg-muted">{frame.transform.description}</p>
            <div className="mt-1 flex flex-wrap items-start gap-1.5">
              <Value value={frame.transform.input} />
              <span className="text-accent">→</span>
              <Value value={frame.transform.output} />
            </div>
          </div>
        </Section>
      )}

      {frame.stack.length > 0 && (
        <Section title="Call stack">
          <ol className="space-y-1">
            {[...frame.stack].reverse().map((item, index) => (
              <li
                key={`${item.name}-${frame.stack.length - index}`}
                className="flex items-baseline justify-between gap-2 rounded border border-line bg-surface px-2 py-1 font-mono text-[0.75rem]"
              >
                <span>
                  {item.name}({item.args ? item.args.map((arg) => formatValue(arg)).join(", ") : ""})
                </span>
                {item.line !== undefined && <span className="text-[0.65rem] text-fg-muted">line {item.line}</span>}
              </li>
            ))}
          </ol>
        </Section>
      )}

      {frame.source && (
        <Section title="Source">
          <p className="font-mono text-[0.7rem] text-fg-muted">
            {frame.source.path}:{frame.source.lines[0]}–{frame.source.lines[1]}
          </p>
        </Section>
      )}

      {frame.assessment && (
        <Section title="Checkpoint">
          <p className="text-[0.8125rem] leading-relaxed">{frame.assessment.question}</p>
          <ul className="mt-1.5 space-y-1">
            {frame.assessment.options.map((option, index) => {
              const chosen = answer === index;
              const correct = frame.assessment?.correct === index;
              const show = answer !== null;
              return (
                <li key={index}>
                  <button
                    type="button"
                    onClick={() => onAnswer(index)}
                    aria-pressed={chosen}
                    className={`w-full rounded border px-2 py-1 text-left text-[0.75rem] hover:bg-raised ${
                      show && correct
                        ? "border-accent text-accent"
                        : chosen
                          ? "border-line bg-raised"
                          : "border-line"
                    }`}
                  >
                    {option}
                  </button>
                </li>
              );
            })}
          </ul>
          {answer !== null && frame.assessment && (
            <p className="mt-1.5 text-[0.75rem] leading-relaxed text-fg-muted">
              {answer === frame.assessment.correct ? "Correct. " : "Not quite. "}
              {frame.assessment.explanation}
            </p>
          )}
        </Section>
      )}

      {lesson.parameters && lesson.parameters.length > 0 && (
        <Section title="Parameters">
          <div className="space-y-1.5">
            {lesson.parameters.map((param) => (
              <label key={param.id} className="block text-[0.75rem]">
                <span className="flex justify-between font-mono text-fg-muted">
                  <span>{param.label}</span>
                  <span className="text-fg">{params[param.id] ?? param.value}</span>
                </span>
                <input
                  type="range"
                  min={param.min ?? 0}
                  max={param.max ?? 10}
                  step={param.step ?? 0.1}
                  value={params[param.id] ?? param.value}
                  onChange={(event) => onParam(param.id, Number(event.target.value))}
                  className="mt-0.5 h-1.5 w-full cursor-pointer accent-[var(--accent)]"
                  aria-label={param.label}
                />
              </label>
            ))}
          </div>
        </Section>
      )}

      {(selectedNode || selectedEdge) && (
        <Section title="Inspector">
          {selectedNode && (
            <div className="rounded border border-line bg-surface p-2.5">
              <p className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">{selectedNode.component}</p>
              <p className="mt-0.5 font-mono text-[0.8125rem] font-semibold">{selectedNode.label}</p>
              {selectedNode.detail && <p className="mt-1 text-[0.8125rem] leading-relaxed">{selectedNode.detail}</p>}
              {frame.nodeStates[selectedNode.id] && (
                <p className="mt-1 font-mono text-[0.7rem] text-accent">state: {frame.nodeStates[selectedNode.id]}</p>
              )}
            </div>
          )}
          {selectedEdge && (
            <div className="rounded border border-line bg-surface p-2.5">
              <p className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">{selectedEdge.kind ?? "connection"}</p>
              <p className="mt-0.5 font-mono text-[0.8125rem] font-semibold">
                {selectedEdge.from} → {selectedEdge.to}
              </p>
              {selectedEdge.label && <p className="mt-1 text-[0.8125rem] leading-relaxed">Carries: {selectedEdge.label}</p>}
              {selectedEdge.condition && (
                <p className="mt-1 text-[0.75rem] text-fg-muted">
                  condition: <span className="font-mono">{selectedEdge.condition}</span>
                  {selectedEdge.branch ? ` (${selectedEdge.branch})` : ""}
                </p>
              )}
            </div>
          )}
        </Section>
      )}

      {!selectedNode && !selectedEdge && (
        <p className="mt-3 text-[0.6875rem] leading-relaxed text-fg-muted">
          Click a component or a connection in the scene to inspect it. {describeFrameTail(frame)}
        </p>
      )}
    </div>
  );
}

function describeFrameTail(frame: SceneFrame): string {
  return frame.activeNodes.length > 0 ? describeFrame(frame, new Map()).split(". ").slice(1, 2).join(". ") + "." : "Drag to pan, scroll to zoom, and press 0 to fit the scene.";
}
