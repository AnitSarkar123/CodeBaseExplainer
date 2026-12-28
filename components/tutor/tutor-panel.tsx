"use client";

import { useState } from "react";

import type { ContributionData } from "@/lib/tutor/contribution";
import { TUTOR_LEVELS, TUTOR_LEVEL_LABEL, type TutorQuestion, type TutorResult } from "@/lib/tutor/schema";
import { openChat } from "@/lib/ui/chat-url";
import { ContributionView } from "./contribution-view";
import { useTutor } from "./use-tutor";

// The repository-aware AI tutor panel. Explanations, comparisons and all
// exercise kinds come from the repository agent; the learning path and
// prerequisite list are deterministic; contribution mode is built from real
// repository files and the GitHub API.

export type TutorPanelProps = {
  analysisId: string;
  lessonId?: string;
  lessonTitle?: string;
  subject?: string;
  stepTitle?: string;
  node?: { id: string; label: string; component: string; paths: string[] } | null;
  edge?: { id: string; label?: string } | null;
};

const BUTTON = "rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-fg-muted hover:bg-raised disabled:opacity-40";

function SourceList({ sources }: { sources: Array<{ path: string; lines?: [number, number] }> }) {
  if (sources.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1">
      {sources.map((source, index) => (
        <li key={`${source.path}-${index}`} className="rounded border border-line px-1 font-mono text-[0.62rem] text-fg-muted">
          {source.path}
          {source.lines ? `:${source.lines[0]}–${source.lines[1]}` : ""}
        </li>
      ))}
    </ul>
  );
}

export function TutorPanel({
  analysisId,
  lessonId,
  lessonTitle,
  subject,
  stepTitle,
  node = null,
  edge = null,
}: TutorPanelProps) {
  const { progress, patch, ask, result, loading, error, setResult } = useTutor(analysisId);
  const [compareWith, setCompareWith] = useState("");
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [contribution, setContribution] = useState<ContributionData | null>(null);
  const [contribLoading, setContribLoading] = useState(false);
  const [contribError, setContribError] = useState<string | null>(null);

  const completed = lessonId !== undefined && progress.completedLessons.includes(lessonId);
  const bookmarked = lessonId !== undefined && progress.bookmarks.includes(lessonId);
  const context = {
    lessonId,
    lessonTitle,
    subject,
    stepTitle,
    node: node ? { id: node.id, label: node.label, component: node.component, paths: node.paths } : undefined,
    edge: edge ? { id: edge.id, label: edge.label } : undefined,
  };

  async function explain(style: "standard" | "alternative" | "deeper") {
    await ask({ task: "explain", level: progress.level, style, context, lessonId });
  }

  async function loadContribution() {
    setContribLoading(true);
    setContribError(null);
    try {
      const response = await fetch(`/api/tutor/contribution?analysisId=${encodeURIComponent(analysisId)}`, { cache: "no-store" });
      const body = (await response.json().catch(() => null)) as ContributionData | { error?: string } | null;
      if (!response.ok || !body || "error" in body) {
        setContribError((body as { error?: string } | null)?.error ?? "contribution data could not be loaded");
        return;
      }
      setContribution(body as ContributionData);
      setResult(null);
    } catch {
      setContribError("contribution data could not be loaded");
    } finally {
      setContribLoading(false);
    }
  }

  function answerQuiz(question: TutorQuestion, correct: boolean) {
    void patch({ quiz: { lessonId: lessonId ?? "", concept: question.concept, correct } });
  }

  const attach = node?.paths?.[0] ? `file:${node.paths[0]}` : undefined;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="space-y-2 border-b border-line pb-3">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Tutor</span>
          <select
            value={progress.level}
            onChange={(event) => void patch({ level: event.target.value as typeof progress.level })}
            aria-label="Explanation level"
            className="ml-auto rounded border border-line bg-surface px-1 py-0.5 text-[0.65rem] text-fg-muted outline-none focus:border-accent"
          >
            {TUTOR_LEVELS.map((level) => (
              <option key={level} value={level}>
                {TUTOR_LEVEL_LABEL[level]}
              </option>
            ))}
          </select>
        </div>
        <p className="text-[0.7rem] leading-relaxed text-fg-muted">
          {lessonTitle ? (
            <>
              Lesson: <span className="text-fg">{lessonTitle}</span>
            </>
          ) : (
            "Ask about the current scene."
          )}
          {node && (
            <>
              {" "}· component: <span className="font-mono text-fg">{node.label}</span>
            </>
          )}
          {!node && edge && (
            <>
              {" "}· connection: <span className="font-mono text-fg">{edge.id}</span>
            </>
          )}
        </p>

        <div className="flex flex-wrap gap-1">
          <button type="button" className={BUTTON} onClick={() => void explain("standard")} disabled={loading}>
            Explain
          </button>
          <button type="button" className={BUTTON} onClick={() => void explain("alternative")} disabled={loading}>
            Another way
          </button>
          <button type="button" className={BUTTON} onClick={() => void explain("deeper")} disabled={loading}>
            Go deeper
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "quiz", level: progress.level, context, lessonId })} disabled={loading}>
            Quiz me
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "practice", level: progress.level, context, lessonId })} disabled={loading}>
            Practice
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "predict", level: progress.level, context, lessonId })} disabled={loading}>
            Predict
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "debug", level: progress.level, context, lessonId })} disabled={loading}>
            Debug
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "navigation", level: progress.level, context, lessonId })} disabled={loading}>
            Find the source
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "prerequisites", level: progress.level, lessonId, context })} disabled={loading}>
            Prerequisites
          </button>
          <button type="button" className={BUTTON} onClick={() => void ask({ task: "path", level: progress.level, context, lessonId })} disabled={loading}>
            Learning path
          </button>
          <button type="button" className={BUTTON} onClick={() => void loadContribution()} disabled={contribLoading}>
            {contribLoading ? "Loading…" : "Contribution mode"}
          </button>
        </div>

        <div className="flex items-center gap-1">
          <input
            type="text"
            value={compareWith}
            onChange={(event) => setCompareWith(event.target.value)}
            placeholder="Compare selected component with…"
            aria-label="Compare with concept"
            className="min-w-0 flex-1 rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.68rem] outline-none placeholder:text-fg-muted focus:border-accent"
          />
          <button
            type="button"
            className={BUTTON}
            disabled={loading || compareWith.trim() === ""}
            onClick={() => void ask({ task: "compare", level: progress.level, context, lessonId, conceptA: node?.label ?? lessonTitle, conceptB: compareWith.trim() })}
          >
            Compare
          </button>
        </div>

        {lessonId && (
          <div className="flex gap-1">
            <button
              type="button"
              className={`${BUTTON} ${completed ? "border-accent text-accent" : ""}`}
              onClick={() => void patch(completed ? { uncomplete: lessonId } : { complete: lessonId })}
            >
              {completed ? "✓ Completed" : "Mark lesson complete"}
            </button>
            <button
              type="button"
              className={`${BUTTON} ${bookmarked ? "border-accent text-accent" : ""}`}
              onClick={() => void patch(bookmarked ? { unbookmark: lessonId } : { bookmark: lessonId })}
            >
              {bookmarked ? "★ Bookmarked" : "☆ Bookmark"}
            </button>
            <button type="button" className={BUTTON} onClick={() => openChat(attach)} title="Open the repository chat for a follow-up question">
              Ask follow-up
            </button>
          </div>
        )}
      </div>

      {loading && <p className="mt-2 font-mono text-[0.7rem] text-fg-muted">Investigating the repository…</p>}
      {error && (
        <p role="alert" className="mt-2 text-[0.72rem] leading-relaxed text-fg">
          {error}
        </p>
      )}

      {result && !loading && (
        <div className="mt-3">
          <TutorResultView
            result={result}
            choices={choices}
            revealed={revealed}
            onChoose={(question, index) => {
              setChoices((current) => ({ ...current, [question.id]: index }));
              answerQuiz(question, index === question.correct);
            }}
            onReveal={(question) => setRevealed((current) => ({ ...current, [question.id]: true }))}
            onSelfCheck={(question, correct) => answerQuiz(question, correct)}
          />
        </div>
      )}

      {contribution && (
        <div className="mt-3 border-t border-line pt-3">
          <ContributionView data={contribution} />
        </div>
      )}
      {contribError && <p className="mt-2 text-[0.72rem] text-fg">{contribError}</p>}

      <div className="mt-3 border-t border-line pt-2 text-[0.68rem] text-fg-muted">
        <p className="font-mono uppercase tracking-wider">Progress</p>
        <p className="mt-0.5">
          {progress.completedLessons.length} completed · {progress.bookmarks.length} bookmarked ·{" "}
          {progress.quizResults.filter((entry) => entry.correct).length}/{progress.quizResults.length} quiz correct
        </p>
        {progress.weakConcepts.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {progress.weakConcepts.map((concept) => (
              <button
                key={concept}
                type="button"
                onClick={() => void patch({ resolveWeak: concept })}
                title="Mark this concept as reviewed"
                className="rounded border border-line px-1 text-[0.62rem] hover:bg-raised"
              >
                {concept} ×
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TutorResultView({
  result,
  choices,
  revealed,
  onChoose,
  onReveal,
  onSelfCheck,
}: {
  result: TutorResult;
  choices: Record<string, number>;
  revealed: Record<string, boolean>;
  onChoose: (question: TutorQuestion, index: number) => void;
  onReveal: (question: TutorQuestion) => void;
  onSelfCheck: (question: TutorQuestion, correct: boolean) => void;
}) {
  if (result.kind === "explanation") {
    return (
      <div>
        <h4 className="text-[0.8125rem] font-semibold">{result.title}</h4>
        <p className="mt-1 whitespace-pre-line text-[0.78rem] leading-relaxed">{result.body}</p>
        {result.keyPoints.length > 0 && (
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[0.75rem]">
            {result.keyPoints.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
        )}
        <SourceList sources={result.sources} />
        {result.followUps.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {result.followUps.map((followUp) => (
              <button key={followUp} type="button" className={BUTTON} onClick={() => openChat()} title="Ask this in the repository chat">
                {followUp}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (result.kind === "comparison") {
    return (
      <div>
        <h4 className="text-[0.8125rem] font-semibold">{result.title}</h4>
        <p className="mt-1 text-[0.72rem] text-fg-muted">
          {result.left} ↔ {result.right}
        </p>
        <p className="mt-1.5 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Similarities</p>
        <ul className="list-disc pl-4 text-[0.75rem]">
          {result.similarities.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
        <p className="mt-1.5 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Differences</p>
        <ul className="list-disc pl-4 text-[0.75rem]">
          {result.differences.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
        <SourceList sources={result.sources} />
      </div>
    );
  }

  if (result.kind === "questions") {
    return (
      <div>
        <h4 className="text-[0.8125rem] font-semibold">{result.title}</h4>
        <ol className="mt-1.5 space-y-2.5">
          {result.questions.map((question) => {
            const choice = choices[question.id];
            const isRevealed = revealed[question.id] === true;
            return (
              <li key={question.id} className="rounded border border-line bg-surface p-2">
                <p className="text-[0.78rem] font-medium">{question.question}</p>
                {question.options ? (
                  <div className="mt-1 space-y-1">
                    {question.options.map((option, index) => {
                      const chosen = choice === index;
                      const correct = question.correct === index;
                      return (
                        <button
                          key={index}
                          type="button"
                          disabled={choice !== undefined}
                          onClick={() => onChoose(question, index)}
                          aria-pressed={chosen}
                          className={`block w-full rounded border px-2 py-0.5 text-left text-[0.72rem] hover:bg-raised disabled:hover:bg-transparent ${
                            choice !== undefined && correct
                              ? "border-accent text-accent"
                              : chosen
                                ? "border-line bg-raised"
                                : "border-line"
                          }`}
                        >
                          {option}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="mt-1">
                    {!isRevealed ? (
                      <button type="button" className={BUTTON} onClick={() => onReveal(question)}>
                        Show a model answer
                      </button>
                    ) : (
                      <>
                        <p className="rounded border border-line bg-canvas px-2 py-1 font-mono text-[0.7rem]">{question.answer}</p>
                        <div className="mt-1 flex gap-1">
                          <button type="button" className={BUTTON} onClick={() => onSelfCheck(question, true)}>
                            I got it right
                          </button>
                          <button type="button" className={BUTTON} onClick={() => onSelfCheck(question, false)}>
                            Needs review
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                {(choice !== undefined || isRevealed) && (
                  <div className="mt-1.5 text-[0.72rem] leading-relaxed">
                    <p>{question.explanation}</p>
                    <p className="mt-1 text-fg-muted">
                      <span className="font-mono text-[0.62rem] uppercase tracking-wider">Revisit:</span> {question.remediation}
                    </p>
                    {question.source && <SourceList sources={[question.source]} />}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <SourceList sources={result.sources} />
      </div>
    );
  }

  if (result.kind === "path") {
    return (
      <div>
        <p className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Learning path</p>
        {result.weakConcepts.length > 0 && (
          <p className="mt-1 text-[0.7rem] text-fg-muted">Focus concepts: {result.weakConcepts.join(", ")}</p>
        )}
        <ul className="mt-1.5 space-y-1">
          {result.steps.map((step) => (
            <li key={step.lessonId} className="flex items-start gap-1.5 text-[0.75rem]">
              <span
                className={`mt-0.5 shrink-0 rounded border px-1 font-mono text-[0.6rem] ${
                  step.status === "next"
                    ? "border-accent text-accent"
                    : step.status === "review"
                      ? "border-line bg-raised text-fg"
                      : "border-line text-fg-muted"
                }`}
              >
                {step.status}
              </span>
              <span>
                <span className="font-medium">{step.title}</span>
                <span className="block text-[0.7rem] text-fg-muted">{step.reason}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div>
      <p className="font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Prerequisites</p>
      {result.missing.length === 0 ? (
        <p className="mt-1 text-[0.75rem] text-fg-muted">No prerequisite gaps found — you are ready for this lesson.</p>
      ) : (
        <ul className="mt-1.5 space-y-1.5 text-[0.75rem]">
          {result.missing.map((item, index) => (
            <li key={`${item.concept}-${index}`}>
              <span className="font-medium">{item.concept}</span>
              <span className="block text-[0.7rem] text-fg-muted">{item.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
