"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { CourseLesson, CourseOutline } from "@/lib/course/schema";

// Loads a repository course (outline + generated lessons) and starts the
// outline or lesson jobs. Polls while the worker has course jobs active.

export type CourseLessonRow = {
  lessonId: string;
  moduleId: string;
  position: number;
  status: string;
  content: CourseLesson | null;
};

export type CourseJob = { stage: string; lessonId: string | null; status: string; message: string | null };

export type CourseData = {
  outline: CourseOutline | null;
  mode: string | null;
  lessons: CourseLessonRow[];
  jobs: CourseJob[];
};

const POLL_MS = 2500;

export function useCourse(analysisId: string) {
  const [data, setData] = useState<CourseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/course?analysisId=${encodeURIComponent(analysisId)}`, { cache: "no-store" });
      if (response.status === 401) {
        setError("Sign in to load the course.");
        return;
      }
      const body = (await response.json()) as Partial<CourseData> & { error?: string };
      if (!response.ok || "error" in body) {
        setError(body.error ?? "loading the course failed");
        return;
      }
      setData({
        outline: body.outline ?? null,
        mode: body.mode ?? null,
        lessons: body.lessons ?? [],
        jobs: body.jobs ?? [],
      });
      setError(null);
    } catch {
      setError("loading the course failed");
    } finally {
      setLoading(false);
    }
  }, [analysisId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/course?analysisId=${encodeURIComponent(analysisId)}`, { cache: "no-store" });
        if (cancelled) return;
        if (response.status === 401) {
          setError("Sign in to load the course.");
          setLoading(false);
          return;
        }
        const body = (await response.json()) as Partial<CourseData> & { error?: string };
        if (cancelled) return;
        if (!response.ok || "error" in body) {
          setError(body.error ?? "loading the course failed");
          setLoading(false);
          return;
        }
        setData({ outline: body.outline ?? null, mode: body.mode ?? null, lessons: body.lessons ?? [], jobs: body.jobs ?? [] });
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError("loading the course failed");
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [analysisId]);

  const active = (data?.jobs.length ?? 0) > 0;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  const start = useCallback(
    async (payload: { mode?: "standard" | "deep" | "exhaustive"; lessonId?: string }) => {
      if (busy.current) return;
      busy.current = true;
      setStarting(true);
      setError(null);
      try {
        const response = await fetch("/api/course", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ analysisId, ...payload }),
        });
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (!response.ok) {
          setError(body?.error ?? "starting the course failed");
          return;
        }
        await refresh();
      } catch {
        setError("starting the course failed");
      } finally {
        setStarting(false);
        busy.current = false;
      }
    },
    [analysisId, refresh],
  );

  return { data, loading, error, starting, start, refresh };
}
