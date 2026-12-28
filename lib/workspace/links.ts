import type { CourseOutline, CourseLessonPlan } from "../course/schema.ts";

// One place that turns a repository context into URLs. Every section (map,
// source, wiki, learn, chat) builds links through these helpers so the
// analysis id, file path, line range, symbol and lesson id always travel in
// the same shape — and a cross-feature link is just a function call.

export type WorkspaceRef = {
  analysisId: string;
  path?: string;
  start?: number;
  end?: number;
  symbol?: string;
  lessonId?: string;
  wikiSection?: string;
  nodeId?: string;
};

export type WalkDirection = "dependencies" | "dependents";

export type WorkspaceActionId =
  | "ask-ai"
  | "explore-source"
  | "visualize"
  | "learn"
  | "trace"
  | "dependencies"
  | "callers"
  | "impact";

export const ACTION_LABELS: Record<WorkspaceActionId, string> = {
  "ask-ai": "Ask AI",
  "explore-source": "Explore Source",
  visualize: "Visualize This",
  learn: "Learn Interactively",
  trace: "Trace Possible Execution",
  dependencies: "Find Dependencies",
  callers: "Find Callers",
  impact: "Analyze Impact",
};

const base = (analysisId: string, section?: string) =>
  `/analyses/${encodeURIComponent(analysisId)}${section ? `/${section}` : ""}`;

function query(entries: Array<[string, string | undefined]>): string {
  const params = new URLSearchParams();
  for (const [key, value] of entries) if (value !== undefined && value !== "") params.set(key, value);
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

export function sourceUrl(ref: WorkspaceRef): string {
  const range = ref.start !== undefined && ref.end !== undefined && ref.start > 0 && ref.end >= ref.start;
  return `${base(ref.analysisId, "source")}${query([
    ["path", ref.path],
    ["start", range ? String(ref.start) : undefined],
    ["end", range ? String(ref.end) : undefined],
    ["symbol", ref.symbol],
  ])}`;
}

export function mapUrl(ref: WorkspaceRef, walk?: WalkDirection): string {
  return base(ref.analysisId) + query([
    ["file", ref.path],
    ["walk", walk],
  ]);
}

export function wikiUrl(ref: WorkspaceRef): string {
  return `${base(ref.analysisId, "wiki")}${query([["section", ref.wikiSection]])}`;
}

export function learnUrl(ref: WorkspaceRef): string {
  return `${base(ref.analysisId, "learn")}${query([
    ["lesson", ref.lessonId],
    ["file", ref.path],
  ])}`;
}

/** The chat composer's attachment syntax. Symbols win when both are present. */
export function chatAttachFor(ref: WorkspaceRef): string | undefined {
  if (ref.symbol) return `symbol:${ref.symbol}`;
  if (ref.path) return `file:${ref.path}`;
  return undefined;
}

/** Does the path sit in this lesson's scope? Files beat directories. */
export function scopeMatch(lesson: CourseLessonPlan, path: string): number {
  if (lesson.scope.files.includes(path)) return 1000 + path.length;
  let best = 0;
  for (const dir of lesson.scope.dirs) {
    const prefix = dir === "." ? "" : `${dir.replace(/\/$/, "")}/`;
    if (prefix === "" ? path.length > 0 && !path.includes("/") : path.startsWith(prefix)) {
      best = Math.max(best, 100 + prefix.length);
    }
  }
  return best;
}

/** The most specific lesson whose scope covers a file, from the course outline. */
export function lessonForFile(outline: CourseOutline | null | undefined, path: string): CourseLessonPlan | null {
  if (!outline) return null;
  let best: CourseLessonPlan | null = null;
  let bestScore = 0;
  for (const chapter of outline.modules) {
    for (const lesson of chapter.lessons) {
      const score = scopeMatch(lesson, path);
      if (score > bestScore) {
        best = lesson;
        bestScore = score;
      }
    }
  }
  return best;
}

export type ActionLink = { id: WorkspaceActionId; label: string; href: string };

/**
 * The eight context actions, each as a plain URL. "Ask AI" opens the chat
 * dock through its own URL state; the rest navigate to the section that
 * already knows how to show that context.
 */
export function actionLinks(ref: WorkspaceRef, outline?: CourseOutline | null): ActionLink[] {
  const lesson = (ref.lessonId ? null : lessonForFile(outline, ref.path ?? "")) ?? null;
  const lessonId = ref.lessonId ?? lesson?.id;
  return [
    { id: "ask-ai", label: ACTION_LABELS["ask-ai"], href: `${base(ref.analysisId)}${chatQuery(ref)}` },
    { id: "explore-source", label: ACTION_LABELS["explore-source"], href: sourceUrl(ref) },
    { id: "visualize", label: ACTION_LABELS.visualize, href: mapUrl(ref) },
    { id: "learn", label: ACTION_LABELS.learn, href: learnUrl({ ...ref, lessonId }) },
    { id: "trace", label: ACTION_LABELS.trace, href: mapUrl(ref, "dependencies") },
    { id: "dependencies", label: ACTION_LABELS.dependencies, href: mapUrl(ref, "dependencies") },
    { id: "callers", label: ACTION_LABELS.callers, href: mapUrl(ref, "dependents") },
    { id: "impact", label: ACTION_LABELS.impact, href: mapUrl(ref, "dependents") },
  ];
}

function chatQuery(ref: WorkspaceRef): string {
  const attach = chatAttachFor(ref);
  const params = new URLSearchParams({ chat: "1" });
  if (attach) params.set("attach", attach);
  return `?${params.toString()}`;
}
