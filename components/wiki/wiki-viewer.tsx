"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { Markdown } from "@/components/chat/markdown";

// The wiki viewer: the stored document, section-split, citations clickable
// into the source explorer. Generating replaces the row server-side; the
// viewer just re-reads.

type WikiRow = {
  id: string;
  body: string;
  model: string;
  citations: { path?: string; symbol?: string }[];
  dropped_citations: number;
  created_at: string;
};

// [[file:path]] becomes a citation button for the whole file (range 1-1, the
// same convention the explorer uses for path-only evidence); [[symbol:name]]
// becomes inline code - symbols have no line to land on in v1.
function wikiBodyAsMarkdown(body: string): string {
  return body
    .replaceAll(/\[\[file:([^\]]+)\]\]/g, "[$1:1-1]")
    .replaceAll(/\[\[symbol:([^\]]+)\]\]/g, "`$1`");
}
export function WikiViewer({ analysisId }: { analysisId: string }) {
  const router = useRouter();
  const [wiki, setWiki] = useState<WikiRow | null>(null);
  const [status, setStatus] = useState<"loading" | "absent" | "ready" | "generating" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setStatus("loading");
    const response = await fetch(`/api/wiki?analysisId=${analysisId}`);
    if (!response.ok) {
      setStatus("error");
      setError(`reading the wiki failed (${response.status})`);
      return;
    }
    const body = (await response.json()) as { wiki: WikiRow | null };
    setWiki(body.wiki);
    setStatus(body.wiki ? "ready" : "absent");
  }, [analysisId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function generate() {
    setStatus("generating");
    setError(null);
    const response = await fetch("/api/wiki", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysisId }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { error?: string };
      setError(detail.error ?? `generation failed (${response.status})`);
      setStatus(wiki ? "ready" : "absent");
      return;
    }
    await load();
  }

  const openFile = (path: string): void => {
    router.push(`/analyses/${analysisId}/source?path=${encodeURIComponent(path)}`);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h1 className="text-sm font-semibold">Wiki</h1>
        <div className="flex items-center gap-2">
          {status === "error" && <span className="text-xs text-red-600 dark:text-red-400">{error}</span>}
          <button
            type="button"
            onClick={() => void generate()}
            disabled={status === "generating"}
            className="rounded border border-accent px-2 py-0.5 text-xs text-accent hover:bg-raised disabled:opacity-40"
          >
            {wiki ? "Regenerate" : "Generate"}
          </button>
        </div>
      </header>

      {status === "loading" && <p className="p-4 text-sm text-fg-muted">loading…</p>}
      {status === "generating" && (
        <p className="p-4 text-sm text-fg-muted" aria-live="polite">
          Generating from the parsed structure — one pass over files, symbols, routes and the call graph…
        </p>
      )}
      {status === "absent" && (
        <p className="p-4 text-sm text-fg-muted">
          No wiki yet. Generate one from this analysis&apos; parsed structure — every claim is cited to a real file or symbol.
        </p>
      )}
      {status === "ready" && wiki && (
        <article className="mx-auto max-w-3xl p-4">
          <Markdown
            text={wikiBodyAsMarkdown(wiki.body)}
            onCitation={(path) => openFile(path)}
          />
          <footer className="mt-4 border-t border-line pt-2 text-xs text-fg-muted">
            Generated {new Date(wiki.created_at).toLocaleString()} by {wiki.model}. {wiki.citations.length} citations
            resolved{wiki.dropped_citations > 0 ? `, ${wiki.dropped_citations} dropped as unverifiable` : ""}.
          </footer>
        </article>
      )}
    </div>
  );
}

