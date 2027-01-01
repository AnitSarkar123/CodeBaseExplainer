"use client";

import Link from "next/link";
import { useMemo } from "react";
import { openChat } from "@/lib/ui/chat-url";
import { learnUrl } from "@/lib/workspace/links";

import { extractHeadings, WikiMarkdown } from "./wiki-markdown";
import { WikiDiagram } from "./wiki-diagram";
import { stageLabel, type WikiJobStatus } from "@/lib/wiki/job-status";
import type { SectionRow } from "./docs-sidebar";

// One documentation section: breadcrumb, actions, the body, and everything
// that helps a reader keep their place — outline, related sections, and the
// visual pane the Visual Learn view will grow out of.

type Citation = { path?: string; symbol?: string };

function citationsOf(row: SectionRow): Citation[] {
  return Array.isArray(row.citations) ? row.citations.filter((c) => typeof c === "object" && c !== null) : [];
}

function citedPaths(row: SectionRow): string[] {
  return citationsOf(row)
    .map((citation) => citation.path)
    .filter((path): path is string => typeof path === "string");
}

function chapterLabel(path: string): string {
  if (path.startsWith("subsystem:")) return "Subsystems";
  if (path.startsWith("diagram:")) return "Diagrams";
  return "Guide";
}

const VERIFICATION_BADGE: Record<string, { mark: string; label: string; className: string }> = {
  passed: { mark: "✓", label: "verified", className: "text-[var(--incoming)]" },
  corrected: { mark: "✓", label: "corrected", className: "text-[var(--incoming)]" },
  flagged: { mark: "⚠", label: "claims flagged", className: "text-[var(--outgoing)]" },
  unverified: { mark: "·", label: "citation check", className: "text-fg-muted" },
};

export function DocsArticle({
  analysisId,
  section,
  pending,
  job,
  allSections,
  onOpenFile,
  onOpenSymbol,
  onOpenSubsystem,
  onRegenerate,
  onSelectSection,
  visual,
  onToggleVisual,
  regenerating,
}: {
  analysisId: string;
  section: SectionRow | null;
  pending: { title: string } | null;
  job: WikiJobStatus | null;
  allSections: SectionRow[];
  onOpenFile: (path: string) => void;
  onOpenSymbol: (name: string) => void;
  /** Diagram nodes name subsystems, and subsystems live on the map. */
  onOpenSubsystem: (dir: string) => void;
  onRegenerate: (path: string) => void;
  onSelectSection: (path: string) => void;
  visual: boolean;
  onToggleVisual: () => void;
  regenerating: boolean;
}) {
  const headings = useMemo(() => (section ? extractHeadings(section.body) : []), [section]);
  const paths = useMemo(() => (section ? citedPaths(section) : []), [section]);
  const symbols = useMemo(
    () =>
      section
        ? citationsOf(section)
            .map((citation) => citation.symbol)
            .filter((symbol): symbol is string => typeof symbol === "string")
        : [],
    [section],
  );

  // Related sections share cited files or symbols with this one. Overlap is
  // computed from stored citations only — no guessed similarity.
  const related = useMemo(() => {
    if (!section) return [];
    const mine = new Set([...citedPaths(section), ...symbols]);
    if (mine.size === 0) return [];
    return allSections
      .filter((candidate) => candidate.id !== section.id)
      .map((candidate) => {
        const theirs = [...citedPaths(candidate), ...citationsOf(candidate).map((c) => c.symbol).filter((s): s is string => typeof s === "string")];
        const shared = theirs.filter((ref) => mine.has(ref)).length;
        return { row: candidate, shared };
      })
      .filter((entry) => entry.shared > 0)
      .sort((a, b) => b.shared - a.shared || a.row.section_path.localeCompare(b.row.section_path))
      .slice(0, 3);
  }, [section, allSections, symbols]);

  if (pending) {
    const failed = job?.state === "failed";
    return (
      <article className="mx-auto max-w-3xl overflow-y-auto p-4">
        <p className="text-sm text-fg-muted" aria-live="polite">
          <span className="font-mono">{pending.title}</span> —{" "}
          {failed ? (
            <span className="text-[var(--outgoing)]">failed</span>
          ) : (
            (job?.stage ? stageLabel(job.stage) : "queued")
          )}
          {job && job.attempts > 0 && (
            <span className="font-mono text-xs">
              {" "}
              · attempt {job.attempts}
              {job.maxAttempts ? ` of ${job.maxAttempts}` : ""}
            </span>
          )}
          . The worker writes one section per job; everything already stored stays readable while it runs.
        </p>
        {job?.message && !failed && <p className="mt-1 font-mono text-xs text-fg-muted">{job.message}</p>}
        {failed && job?.error && (
          <p className="mt-1 font-mono text-xs text-[var(--outgoing)]">{job.error}</p>
        )}
      </article>
    );
  }

  if (!section) {
    return (
      <article className="mx-auto max-w-3xl overflow-y-auto p-4">
        <p className="text-sm text-fg-muted">Select a section from the sidebar.</p>
      </article>
    );
  }

  const badge = VERIFICATION_BADGE[section.verification_status] ?? VERIFICATION_BADGE.unverified;
  const firstPath = paths[0];
  const isDiagram = section.kind === "diagram";
  // The architecture chapter opens with the stored architecture diagram, the
  // way a CodeWiki-style overview pairs the diagram with its explanation.
  const architectureDiagram =
    section.section_path === "root:architecture"
      ? (allSections.find((row) => row.section_path === "diagram:architecture") ?? null)
      : null;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <article className="mx-auto min-h-0 min-w-0 w-full max-w-3xl flex-1 overflow-y-auto px-6 py-6">
        <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1 font-mono text-[0.6875rem] text-fg-muted">
          <span>Wiki</span>
          <span>/</span>
          <span>{chapterLabel(section.section_path)}</span>
          <span>/</span>
          <span className="text-fg">{section.title}</span>
        </nav>

        <div className="mb-2 flex items-baseline gap-2 border-b border-line pb-2">
          <h1 className="text-xl font-semibold tracking-tight">{section.title}</h1>
          <span className={`font-mono text-[0.6875rem] ${badge.className}`} title={`Verification: ${section.verification_status}`}>
            {badge.mark} {badge.label}
          </span>
          {regenerating && <span className="font-mono text-[0.6875rem] text-fg-muted">regenerating…</span>}
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => openChat(firstPath ? `file:${firstPath}` : undefined)}
            className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-fg-muted hover:bg-raised hover:text-fg"
          >
            Ask AI
          </button>
          <Link
            href={`/analyses/${analysisId}/source${firstPath ? `?path=${encodeURIComponent(firstPath)}` : ""}`}
            className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-fg-muted hover:bg-raised hover:text-fg"
          >
            Explore Source
          </Link>
          <Link
            href={learnUrl({ analysisId, path: firstPath, wikiSection: section.section_path })}
            className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-fg-muted hover:bg-raised hover:text-fg"
          >
            Learn Interactively
          </Link>
          <button
            type="button"
            onClick={onToggleVisual}
            className={`rounded border px-1.5 py-0.5 text-[0.6875rem] ${
              visual ? "border-accent text-accent" : "border-line text-fg-muted hover:bg-raised hover:text-fg"
            }`}
          >
            Visualize This
          </button>
          {!isDiagram && (
            <button
              type="button"
              onClick={() => onRegenerate(section.section_path)}
              disabled={regenerating}
              className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] text-fg-muted hover:bg-raised hover:text-fg disabled:opacity-40"
            >
              Regenerate section
            </button>
          )}
        </div>

        {visual ? (
          <VisualPane
          section={section}
          allSections={allSections}
          onOpenFile={onOpenFile}
          onOpenSymbol={onOpenSymbol}
          onOpenSubsystem={onOpenSubsystem}
          onSelectSection={onSelectSection}
        />
        ) : isDiagram ? (
          <WikiDiagram
            body={section.body}
            onNodeClick={(kind, label) => (kind === "symbol" ? onOpenSymbol(label) : onOpenSubsystem(label))}
          />
        ) : (
          <>
            {architectureDiagram && (
              <figure className="mb-4 rounded border border-line bg-surface p-3">
                <WikiDiagram
                  body={architectureDiagram.body}
                  onNodeClick={(kind, label) => (kind === "symbol" ? onOpenSymbol(label) : onOpenSubsystem(label))}
                />
                <figcaption className="mt-2 border-t border-line pt-2 text-xs leading-relaxed text-fg-muted">
                  Each box is a subsystem directory from the parsed structure; each arrow is the stored count of imports from one
                  subsystem to another (direction: importer → imported). Click a box to open that subsystem on the map. Read the
                  diagram with the explanation below: the fan-in arrows show the core libraries everything depends on, and the
                  arrows leaving the outer boxes show where the rest of the repository plugs in.
                </figcaption>
              </figure>
            )}
            <WikiMarkdown
              text={section.body}
              handlers={{
                onOpenFile,
                onOpenSymbol,
                onDiagramNode: (kind, label) => (kind === "symbol" ? onOpenSymbol(label) : onOpenSubsystem(label)),
              }}
            />
          </>
        )}

        {related.length > 0 && (
          <footer className="mt-6 border-t border-line pt-2">
            <p className="mb-1 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Related sections</p>
            <ul className="space-y-0.5">
              {related.map(({ row, shared }) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => onSelectSection(row.section_path)}
                    className="font-mono text-xs text-accent hover:underline"
                  >
                    {row.title}
                  </button>
                  <span className="ml-1.5 font-mono text-[0.625rem] text-fg-muted">{shared} shared references</span>
                </li>
              ))}
            </ul>
          </footer>
        )}
      </article>

      {headings.length >= 3 && !visual && !isDiagram && (
        <nav aria-label="On this page" className="h-full min-h-0 w-48 shrink-0 self-stretch overflow-y-auto border-l border-line p-3 max-xl:hidden">
          <p className="mb-1 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">On this page</p>
          <ul className="space-y-0.5">
            {headings.map((heading) => (
              <li key={heading.id} className={heading.level === 3 ? "pl-2" : undefined}>
                <a
                  href={`#${heading.id}`}
                  onClick={(event) => {
                    event.preventDefault();
                    document.getElementById(heading.id)?.scrollIntoView({ block: "start" });
                  }}
                  className="block text-[0.6875rem] leading-snug text-fg-muted hover:text-fg"
                >
                  {heading.text}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}

/**
 * The foundation the Visual Learn view will take over: the analysis' real
 * diagrams and this section's cited files, in one place. Everything shown is
 * stored data, deep-linked, no mock visuals.
 */
function VisualPane({
  section,
  allSections,
  onOpenFile,
  onOpenSymbol,
  onOpenSubsystem,
  onSelectSection,
}: {
  section: SectionRow;
  allSections: SectionRow[];
  onOpenFile: (path: string) => void;
  onOpenSymbol: (name: string) => void;
  onOpenSubsystem: (dir: string) => void;
  onSelectSection: (path: string) => void;
}) {
  const diagrams = allSections.filter((row) => row.kind === "diagram");
  const paths = citedPaths(section);
  const symbols = citationsOf(section)
    .map((citation) => citation.symbol)
    .filter((symbol): symbol is string => typeof symbol === "string");
  // The exhaustive mode's lesson-ready contract ends a section with a
  // "Teaching hooks" bullet list; take the bullets that follow the heading.
  const lines = section.body.split("\n");
  const hooksStart = lines.findIndex((line) => /teaching hooks/i.test(line));
  const hooks: string[] = [];
  if (hooksStart !== -1) {
    for (const line of lines.slice(hooksStart + 1)) {
      if (/^- /.test(line.trim())) hooks.push(line.trim().slice(2));
      else if (hooks.length > 0 || line.trim() !== "") break;
    }
  }

  return (
    <div>
      {diagrams.length > 0 ? (
        diagrams.map((diagram) => (
          <div key={diagram.id} className="mb-4">
            <div className="mb-1 flex items-baseline gap-2">
              <h3 className="text-[0.8125rem] font-semibold">{diagram.title}</h3>
              <button
                type="button"
                onClick={() => onSelectSection(diagram.section_path)}
                className="font-mono text-[0.625rem] text-fg-muted hover:text-fg"
              >
                open section
              </button>
            </div>
            <WikiDiagram
              body={diagram.body}
              onNodeClick={(kind, label) => (kind === "symbol" ? onOpenSymbol(label) : onOpenSubsystem(label))}
            />
          </div>
        ))
      ) : (
        <p className="my-2 text-sm text-fg-muted">No diagrams stored for this analysis — run a mode that carries them.</p>
      )}

      {(paths.length > 0 || symbols.length > 0) && (
        <div className="mb-4">
          <p className="mb-1 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Trace it in the source</p>
          <ul className="space-y-0.5">
            {paths.map((path) => (
              <li key={path}>
                <button type="button" onClick={() => onOpenFile(path)} className="font-mono text-xs text-accent hover:underline">
                  {path}
                </button>
              </li>
            ))}
            {symbols.map((symbol) => (
              <li key={symbol}>
                <button type="button" onClick={() => onOpenSymbol(symbol)} className="font-mono text-xs text-accent hover:underline">
                  {symbol}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {hooks.length > 0 && (
        <div>
          <p className="mb-1 font-mono text-[0.625rem] uppercase tracking-wider text-fg-muted">Teaching hooks</p>
          <ul className="list-disc space-y-0.5 pl-5 text-[0.8125rem]">
            {hooks.map((hook, i) => (
              <li key={i}>{hook.replace(/^- /, "")}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
