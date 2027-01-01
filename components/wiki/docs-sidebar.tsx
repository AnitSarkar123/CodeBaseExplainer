"use client";

import { useState } from "react";
import { stageLabel, type WikiJobStatus } from "@/lib/wiki/job-status";
import { LEVEL_LABELS, levelCovers, sectionLevel, type ExplanationLevel } from "@/lib/wiki/levels";

// The documentation navigation: chapters, search, explanation-level filter and
// the coverage summary. A section that is still being generated shows in place
// with a pending mark, so the reader can browse what already stands.

export type SectionRow = {
  id: string;
  section_path: string;
  kind: string;
  title: string;
  body: string;
  model: string;
  citations: Array<{ path?: string; symbol?: string }>;
  dropped_citations: number;
  verification_status: string;
  created_at: string;
};

export type PlannedSection = { sectionPath: string; kind: string; title: string };

export type LevelFilter = "all" | ExplanationLevel;

/** Document order for stored rows: guide chapters, then subsystems, then diagrams. */
const ROOT_ORDER = [
  "overview",
  "stack",
  "structure",
  "architecture",
  "modules",
  "entry-points",
  "flows",
  "endpoints",
  "classes-functions",
  "patterns",
  "data-structures",
  "concurrency",
  "background",
  "error-handling",
  "extension",
  "contributing",
  "deployment",
];

const DIAGRAM_ORDER = ["architecture", "sequence", "data-flow"];

function orderKey(path: string): number {
  if (path.startsWith("root:")) {
    const index = ROOT_ORDER.indexOf(path.slice("root:".length));
    return index === -1 ? ROOT_ORDER.length : index;
  }
  if (path.startsWith("diagram:")) {
    const index = DIAGRAM_ORDER.indexOf(path.slice("diagram:".length));
    return index === -1 ? DIAGRAM_ORDER.length : index;
  }
  return 0;
}

export function sortSections(rows: SectionRow[]): SectionRow[] {
  return [...rows].sort((a, b) => {
    const rank = orderKey(a.section_path) - orderKey(b.section_path) || a.section_path.localeCompare(b.section_path);
    return rank;
  });
}

function chapterOf(path: string): "guide" | "subsystems" | "diagrams" {
  if (path.startsWith("subsystem:")) return "subsystems";
  if (path.startsWith("diagram:")) return "diagrams";
  return "guide";
}

const MARK: Record<string, string> = { passed: "✓", corrected: "✓", flagged: "⚠", unverified: "·" };

function firstMatchingLine(body: string, query: string): string | null {
  const line = body.split("\n").find((candidate) => candidate.toLowerCase().includes(query));
  if (!line) return null;
  const trimmed = line.trim();
  return trimmed.length > 90 ? `${trimmed.slice(0, 90)}…` : trimmed;
}

export function DocsSidebar({
  planned,
  storedByPath,
  selectedPath,
  onSelect,
  search,
  onSearch,
  level,
  onLevel,
  generating,
  metrics,
  jobs,
}: {
  planned: Array<{ path: string; title: string; kind: string }>;
  storedByPath: Map<string, SectionRow>;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  search: string;
  onSearch: (value: string) => void;
  level: LevelFilter;
  onLevel: (value: LevelFilter) => void;
  generating: boolean;
  metrics: { relevant_templates: number; sections_generated: number; cache_hits: number; verification_passed: number; verification_failed: number; wall_time_ms: number; prompt_tokens: number; completion_tokens: number } | null;
  jobs: Map<string, WikiJobStatus>;
}) {
  const query = search.trim().toLowerCase();
  const visible = planned.filter((entry) => {
    const row = storedByPath.get(entry.path);
    if (!levelCovers(level === "all" ? "implementation" : level, sectionLevel(entry.path, entry.kind))) return false;
    if (!query) return true;
    return row ? (row.title + "\n" + row.body).toLowerCase().includes(query) : false;
  });

  const chapters: Array<{ id: "guide" | "subsystems" | "diagrams"; label: string }> = [
    { id: "guide", label: "Guide" },
    { id: "subsystems", label: "Subsystems" },
    { id: "diagrams", label: "Diagrams" },
  ];

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  function toggleChapter(id: string): void {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const modelTotal = metrics?.relevant_templates ?? planned.length;
  const modelStored = planned.filter((entry) => entry.kind !== "diagram" && storedByPath.has(entry.path)).length;
  const coverage = modelTotal > 0 ? Math.round((modelStored / modelTotal) * 100) : 100;

  return (
    <aside className="sticky top-0 flex h-dvh w-64 shrink-0 flex-col self-start border-r border-line">
      <div className="border-b border-line p-2">
        <input
          type="search"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="search the docs…"
          className="w-full rounded border border-line bg-surface px-2 py-1 font-mono text-xs placeholder:text-fg-muted focus:border-accent focus:outline-none"
          aria-label="Search the documentation"
        />
        <div className="mt-1.5 flex gap-0.5" role="group" aria-label="Explanation level">
          {(["all", "intuitive", "technical", "implementation"] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => onLevel(option)}
              className={`rounded border px-1.5 py-0.5 text-[0.6875rem] ${
                level === option ? "border-accent bg-raised text-fg" : "border-line text-fg-muted hover:bg-raised"
              }`}
            >
              {option === "all" ? "All" : LEVEL_LABELS[option]}
            </button>
          ))}
        </div>
      </div>

      <nav aria-label="Documentation sections" className="min-h-0 flex-1 overflow-y-auto py-1">
        {chapters.map((chapter, chapterIndex) => {
          const entries = visible.filter((entry) => chapterOf(entry.path) === chapter.id);
          if (entries.length === 0) return null;
          const isCollapsed = collapsed.has(chapter.id);
          return (
            <div key={chapter.id}>
              <button
                type="button"
                onClick={() => toggleChapter(chapter.id)}
                aria-expanded={!isCollapsed}
                className="flex w-full items-center gap-1 px-3 pb-1 pt-3 text-left font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted hover:text-fg"
              >
                <span aria-hidden className="w-2">{isCollapsed ? "▸" : "▾"}</span>
                <span>
                  {chapterIndex + 1}. {chapter.label}
                </span>
              </button>
              {!isCollapsed && entries.map((entry, entryIndex) => {
                const row = storedByPath.get(entry.path);
                const snippet = query && row ? firstMatchingLine(row.body, query) : null;
                const job = jobs.get(entry.path);
                const pending = !row;
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => onSelect(entry.path)}
                    className={`block w-full border-l-2 px-3 py-1 text-left hover:bg-raised ${selectedPath === entry.path ? "border-accent bg-raised" : "border-transparent"}`}
                  >
                    <span className="flex items-baseline gap-1.5">
                      <span className="w-2 shrink-0 text-center font-mono text-[0.6875rem]">
                        {row ? (MARK[row.verification_status] ?? "·") : "…"}
                      </span>
                      <span className={`truncate font-mono text-xs ${selectedPath === entry.path ? "text-fg" : "text-fg-muted"}`}>
                        {chapterIndex + 1}.{entryIndex + 1} {entry.title}
                      </span>
                    </span>
                    {pending && (
                      <span
                        className={`block pl-3.5 font-mono text-[0.6875rem] leading-snug ${
                          job?.state === "failed" ? "text-[var(--outgoing)]" : "text-fg-muted"
                        }`}
                      >
                        {job?.state === "failed"
                          ? `failed${job.attempts > 0 ? ` (attempt ${job.attempts}${job.maxAttempts ? `/${job.maxAttempts}` : ""})` : ""}`
                          : job?.stage
                            ? stageLabel(job.stage)
                            : "queued"}
                      </span>
                    )}
                    {snippet && <span className="block pl-3.5 text-[0.6875rem] leading-snug text-fg-muted">{snippet}</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
        {visible.length === 0 && (
          <p className="px-3 py-2 text-xs text-fg-muted">{query ? `nothing matches “${search}”` : "no sections at this level"}</p>
        )}
      </nav>

      <div className="border-t border-line px-3 py-2">
        <div className="flex items-baseline justify-between font-mono text-[0.6875rem] text-fg-muted">
          <span>
            coverage {modelStored}/{modelTotal}
          </span>
          {metrics && metrics.verification_passed + metrics.verification_failed > 0 && (
            <span>
              ✓{metrics.verification_passed} ⚠{metrics.verification_failed}
            </span>
          )}
        </div>
        <div className="mt-1 h-1 overflow-hidden rounded bg-raised" title={`${coverage}% of the planned sections are stored`}>
          <div
            className={`h-full ${generating ? "animate-pulse bg-accent" : "bg-accent"}`}
            style={{ width: `${coverage}%` }}
          />
        </div>
        {metrics && (
          <p className="mt-1 font-mono text-[0.625rem] text-fg-muted">
            {metrics.cache_hits > 0 && `${metrics.cache_hits} cached · `}
            {(metrics.prompt_tokens + metrics.completion_tokens).toLocaleString("en-US")} tokens
            {metrics.wall_time_ms > 0 && ` · ${(metrics.wall_time_ms / 1000).toFixed(1)}s`}
          </p>
        )}
      </div>
    </aside>
  );
}
