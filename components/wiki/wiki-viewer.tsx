"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { DocsSidebar, sortSections, type LevelFilter, type PlannedSection, type SectionRow } from "./docs-sidebar";
import { DocsArticle } from "./docs-article";
import { exportMarkdown } from "@/lib/wiki/export";
import type { WikiJobStatus } from "@/lib/wiki/job-status";
import { isWikiMode, MODE_LABELS } from "@/lib/wiki/modes";

// The repository's documentation reader. Sections stream in from the worker
// one job at a time, so the interface never blocks: what is stored is
// browsable immediately, what is pending shows in place with its progress.

type MetricsRow = {
  mode: string;
  relevant_templates: number;
  sections_generated: number;
  cache_hits: number;
  verification_passed: number;
  verification_failed: number;
  dropped_citations: number;
  prompt_tokens: number;
  completion_tokens: number;
  wall_time_ms: number;
};

type DocsData = {
  repository: { owner: string; name: string };
  commitSha: string | null;
  sections: SectionRow[];
  metrics: MetricsRow | null;
  jobs: WikiJobStatus[];
  stale: { id: string; commit_sha: string } | null;
};

const MODES = ["quick", "standard", "deep", "exhaustive"] as const;

function sessionKey(analysisId: string): string {
  return `cartograph-wiki-plan:${analysisId}`;
}

export function WikiViewer({ analysisId }: { analysisId: string }) {
  const router = useRouter();
  const [data, setData] = useState<DocsData | null>(null);
  const [planned, setPlanned] = useState<PlannedSection[]>(() => {
    // The plan survives reloads in sessionStorage: it tells the reader which
    // sections are still on their way, and none of it is server state.
    try {
      const raw = sessionStorage.getItem(sessionKey(analysisId));
      return raw ? (JSON.parse(raw) as PlannedSection[]) : [];
    } catch {
      return [];
    }
  });
  const [status, setStatus] = useState<"loading" | "absent" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<(typeof MODES)[number]>("standard");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState<LevelFilter>("all");
  const [visual, setVisual] = useState(false);
  // path → when the regeneration was requested. Marks clear from inside the
  // poll callback, never from an effect: a section whose row comes back fresh,
  // or whose request timed out, stops spinning either way.
  const [regenerating, setRegenerating] = useState<Map<string, number>>(new Map());
  const [generating, setGenerating] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async (): Promise<DocsData> => {
    const response = await fetch(`/api/wiki?analysisId=${analysisId}`);
    if (!response.ok) throw new Error(`reading the documentation failed (${response.status})`);
    return (await response.json()) as DocsData;
  }, [analysisId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const loaded = await load();
        if (cancelled) return;
        setData(loaded);
        const params = new URLSearchParams(window.location.search);
        const requested = params.get("section");
        const stored = sortSections(loaded.sections);
        setSelectedPath((current) => current ?? (requested ?? stored[0]?.section_path ?? null));
        setMode(isWikiMode(loaded.metrics?.mode) ? loaded.metrics.mode : "standard");
        if (params.get("view") === "visual") setVisual(true);
        setStatus("absent");
      } catch (cause) {
        if (cancelled) return;
        setStatus("error");
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  const storedByPath = useMemo(() => new Map((data?.sections ?? []).map((section) => [section.section_path, section])), [data]);
  const jobByPath = useMemo(() => new Map((data?.jobs ?? []).map((job) => [job.sectionPath, job])), [data]);

  // Planned entries the reader is waiting for, plan order first. Planned is
  // the POST's answer (kept in sessionStorage), so a reload mid-run still
  // shows what is on its way.
  const missing = useMemo(
    () => planned.filter((entry) => !storedByPath.has(entry.sectionPath)),
    [planned, storedByPath],
  );

  const stopPolling = (): void => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const busy = missing.length > 0 || regenerating.size > 0;
  useEffect(() => {
    if (!busy) return;
    if (pollRef.current) return;
    pollRef.current = setInterval(() => {
      void load()
        .then((loaded) => {
          setData(loaded);
          const rows = new Map(loaded.sections.map((section) => [section.section_path, section]));
          setRegenerating((current) => {
            const next = new Map<string, number>();
            for (const [path, requestedAt] of current) {
              const row = rows.get(path);
              const fresh = row && Date.now() - Date.parse(row.created_at) < 60_000;
              if (fresh || Date.now() - requestedAt > 120_000) continue;
              next.set(path, requestedAt);
            }
            return next;
          });
        })
        .catch(() => undefined);
    }, 4_000);
    return stopPolling;
  }, [busy, load]);

  useEffect(() => stopPolling, []);

  const navigate = (path: string | null, view: "doc" | "visual"): void => {
    setSelectedPath(path);
    const url = new URL(window.location.href);
    if (path) url.searchParams.set("section", path);
    else url.searchParams.delete("section");
    if (view === "visual") url.searchParams.set("view", "visual");
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  };

  async function generate(): Promise<void> {
    setError(null);
    setGenerating(true);
    const response = await fetch("/api/wiki", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysisId, mode }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { error?: string };
      setError(detail.error ?? `planning the run failed (${response.status})`);
      setGenerating(false);
      return;
    }
    const plan = (await response.json()) as { sections: PlannedSection[] };
    const modelSections = plan.sections.filter((section) => section.kind !== "diagram");
    const diagrams = plan.sections.filter((section) => section.kind === "diagram");
    setPlanned([...modelSections, ...diagrams]);
    try {
      sessionStorage.setItem(sessionKey(analysisId), JSON.stringify([...modelSections, ...diagrams]));
    } catch {
      // Storage full or unavailable: the reader just loses pending markers.
    }
    setSelectedPath((current) => current ?? modelSections[0]?.sectionPath ?? diagrams[0]?.sectionPath ?? null);
    const loaded = await load().catch(() => data);
    if (loaded) setData(loaded);
    setGenerating(false);
  }

  async function regenerateSection(path: string): Promise<void> {
    setError(null);
    setRegenerating((current) => new Map(current).set(path, Date.now()));
    const response = await fetch("/api/wiki", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysisId, sectionPath: path }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { error?: string };
      setError(detail.error ?? `regeneration failed (${response.status})`);
      setRegenerating((current) => {
        const next = new Map(current);
        next.delete(path);
        return next;
      });
      return;
    }
    if (!planned.some((entry) => entry.sectionPath === path)) {
      const row = storedByPath.get(path);
      setPlanned((current) => [...current, { sectionPath: path, kind: row?.kind ?? "synthesis", title: row?.title ?? path }]);
    }
    const loaded = await load().catch(() => undefined);
    if (loaded) setData(loaded);
  }

  function exportDocs(): void {
    if (!data) return;
    const markdown = exportMarkdown(data.repository, data.commitSha, data.metrics?.mode ?? mode, data.sections);
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${data.repository.name}-wiki.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const openFile = (path: string): void => {
    router.push(`/analyses/${analysisId}/source?path=${encodeURIComponent(path)}`);
  };
  const openSymbol = (name: string): void => {
    router.push(`/analyses/${analysisId}/source?symbol=${encodeURIComponent(name)}`);
  };
  const openMap = (): void => {
    router.push(`/analyses/${analysisId}`);
  };

  const stored = useMemo(() => data?.sections ?? [], [data]);
  const hasContent = stored.length > 0 || planned.length > 0;

  // Sidebar entries: the plan when there is one (so pending sections show in
  // place), otherwise the stored rows themselves.
  const plannedEntries = useMemo(() => {
    if (planned.length > 0) {
      return planned.map((entry) => ({ path: entry.sectionPath, title: entry.title, kind: entry.kind }));
    }
    return sortSections(stored).map((row) => ({ path: row.section_path, title: row.title, kind: row.kind }));
  }, [planned, stored]);

  const verifiedCount = stored.filter(
    (row) => row.verification_status === "passed" || row.verification_status === "corrected",
  ).length;
  const activeRow = selectedPath ? storedByPath.get(selectedPath) ?? null : null;
  const activePending = selectedPath ? (missing.find((entry) => entry.sectionPath === selectedPath) ?? null) : null;
  const generating = missing.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h1 className="text-sm font-semibold">
          Documentation
          <span className="ml-2 font-normal text-fg-muted" aria-live="polite">
            {stored.length > 0 || generating
              ? `${plannedEntries.filter((entry) => storedByPath.has(entry.path) && entry.kind !== "diagram").length}/${plannedEntries.filter((entry) => entry.kind !== "diagram").length} sections`
              : ""}
            {verifiedCount > 0 ? ` · ${verifiedCount} verified` : ""}
          </span>
        </h1>
        <div className="flex items-center gap-2">
          {error && <span className="text-xs text-red-600 dark:text-red-400">{error}</span>}
          <button
            type="button"
            onClick={exportDocs}
            disabled={stored.length === 0}
            className="rounded border border-line px-2 py-0.5 text-xs text-fg-muted hover:bg-raised hover:text-fg disabled:opacity-40"
          >
            Export
          </button>
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as (typeof MODES)[number])}
            className="rounded border border-line bg-surface px-1 py-0.5 font-mono text-xs"
            aria-label="Documentation depth"
          >
            {MODES.map((option) => (
              <option key={option} value={option}>
                {MODE_LABELS[option]}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void generate()}
            disabled={generating}
            className={`inline-flex items-center gap-1.5 rounded border border-accent px-2 py-0.5 text-xs text-accent hover:bg-raised disabled:opacity-70 ${generating ? "animate-wiki-working" : ""}`}
          >
            {generating && <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current animate-wiki-spin" />}
            {generating ? "Regenerating…" : stored.length > 0 ? "Regenerate" : "Generate"}
          </button>
        </div>
      </header>

      {status === "loading" && <p className="p-4 text-sm text-fg-muted">loading…</p>}
      {status === "error" && <p className="p-4 text-sm text-red-600 dark:text-red-400">{error}</p>}

      {status === "absent" && data && !hasContent && (
        <EmptyState onGenerate={() => void generate()} generating={false} />
      )}

      {data && hasContent && (
        <div className="flex min-h-0 flex-1">
          <DocsSidebar
            planned={plannedEntries}
            storedByPath={storedByPath}
            selectedPath={selectedPath}
            onSelect={(path) => navigate(path, visual ? "visual" : "doc")}
            search={search}
            onSearch={setSearch}
            level={level}
            onLevel={setLevel}
            generating={generating}
            metrics={data.metrics}
            jobs={jobByPath}
          />
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {data.stale && (
              <div className="flex shrink-0 items-center gap-2 border-b border-line bg-raised px-3 py-1.5 text-xs">
                <span className="font-mono text-[var(--outgoing)]">⚠ stale</span>
                <span className="text-fg-muted">
                  A newer analysis of this repository exists
                  {data.stale.commit_sha ? ` (${data.stale.commit_sha.slice(0, 7)})` : ""}; these docs describe{" "}
                  <span className="font-mono">{data.commitSha?.slice(0, 7) ?? "the parsed structure"}</span>.
                </span>
                <Link
                  href={`/analyses/${data.stale.id}/wiki`}
                  className="ml-auto rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-accent hover:bg-surface"
                >
                  Open latest
                </Link>
              </div>
            )}
            <DocsArticle
              analysisId={analysisId}
              section={activeRow}
              pending={activePending ? { title: activePending.title } : null}
              job={selectedPath ? jobByPath.get(selectedPath) ?? null : null}
              allSections={stored}
              onOpenFile={openFile}
              onOpenSymbol={openSymbol}
              onOpenSubsystem={openMap}
              onRegenerate={(path) => void regenerateSection(path)}
              onSelectSection={(path) => navigate(path, visual ? "visual" : "doc")}
              visual={visual}
              onToggleVisual={() => {
                setVisual((current) => !current);
                const url = new URL(window.location.href);
                if (!visual) url.searchParams.set("view", "visual");
                else url.searchParams.delete("view");
                window.history.replaceState(null, "", url);
              }}
              regenerating={regenerating.has(selectedPath ?? "")}
            />
          </main>
        </div>
      )}
    </div>
  );
}

function EmptyState({ onGenerate, generating }: { onGenerate: () => void; generating: boolean }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md text-center">
        <h2 className="text-sm font-semibold">No documentation yet</h2>
        <p className="mt-1 text-[0.8125rem] leading-relaxed text-fg-muted">
          Generate documentation from this analysis&apos; parsed structure. Every claim is cited to a real file or symbol,
          sections without evidence are not written, and each section is verified against the stored graph.
        </p>
        <p className="mt-2 text-[0.8125rem] text-fg-muted">
          Quick writes four sections from a handful of subsystems. Exhaustive documents every subsystem and verifies
          everything. Generation runs in the worker, one section per job — you can read while it works.
        </p>
        <button
          type="button"
          onClick={onGenerate}
          disabled={generating}
          className="mt-3 rounded border border-accent px-3 py-1 text-xs text-accent hover:bg-raised disabled:opacity-40"
        >
          Generate documentation
        </button>
      </div>
    </div>
  );
}
