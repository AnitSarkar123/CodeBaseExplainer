"use client";

import { useCallback, useEffect, useState } from "react";

import { defaultProgress, type TutorContext, type TutorLevel, type TutorResult, type TutorStyle, type TutorTask } from "@/lib/tutor/schema";
import type { ProgressPatch } from "@/lib/tutor/progress";

// Client state for the tutor: the learner's persisted progress and the last
// structured answer from the tutor API. Progress is written through the
// RLS-scoped route so each learner only ever touches their own rows.

export type TutorAskRequest = {
  task: TutorTask | "path" | "prerequisites";
  level: TutorLevel;
  style?: TutorStyle;
  conceptA?: string;
  conceptB?: string;
  lessonId?: string;
  context?: TutorContext;
};

export function useTutor(analysisId: string | undefined) {
  const [progress, setProgress] = useState(defaultProgress());
  const [result, setResult] = useState<TutorResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!analysisId) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/tutor/progress?analysisId=${encodeURIComponent(analysisId)}`, { cache: "no-store" });
        if (!cancelled && response.ok) {
          const body = (await response.json()) as { progress?: typeof progress; lastResult?: TutorResult | null };
          if (body.progress) setProgress(body.progress);
          // The answer the tutor produced before a timeout or sign-out.
          if (body.lastResult) setResult(body.lastResult);
        }
      } catch {
        // Progress is additive; a failed read just leaves the defaults.
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [analysisId]);

  const patch = useCallback(
    async (change: ProgressPatch) => {
      if (!analysisId) return;
      try {
        const response = await fetch("/api/tutor/progress", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ analysisId, patch: change }),
        });
        if (response.ok) {
          const body = (await response.json()) as { progress?: typeof progress };
          if (body.progress) setProgress(body.progress);
        }
      } catch {
        // The UI keeps the previous progress if a write fails.
      }
    },
    [analysisId],
  );

  const ask = useCallback(
    async (request: TutorAskRequest) => {
      if (!analysisId) return;
      setLoading(true);
      setError(null);
      try {
        const response = await fetch("/api/tutor", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ analysisId, ...request }),
        });
        const body = (await response.json().catch(() => null)) as { result?: TutorResult; error?: string } | null;
        if (!response.ok || !body?.result) {
          setResult(null);
          setError(body?.error ?? "the tutor could not answer");
          return;
        }
        setResult(body.result);
      } catch {
        setError("the tutor could not answer");
      } finally {
        setLoading(false);
      }
    },
    [analysisId],
  );

  return { progress, patch, ask, result, loading, error, loaded, setResult };
}
