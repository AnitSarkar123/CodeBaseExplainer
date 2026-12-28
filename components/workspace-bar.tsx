"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { HISTORY_EVENT, forAnalysis, readBookmarks, readRecent, type HistoryEntry } from "@/lib/workspace/history";
import { sourceUrl } from "@/lib/workspace/links";

// The shared workspace bar: repository identity and analysed commit, freshness,
// global repository search, and the learner's bookmarks / recently viewed
// content. Every section renders inside the same shell, so this is the one
// place those things live.

const ANALYSIS_PATH = /^\/analyses\/([0-9a-fA-F-]{36})/;

type ContextResponse = {
  repository: { owner: string; name: string };
  commitSha: string | null;
  stale: { id: string; commitSha: string | null } | null;
};

type SearchFile = { path: string };
type SearchSymbol = { name: string; kind: string; path: string };

export function WorkspaceBar() {
  const pathname = usePathname() ?? "";
  const analysisId = useMemo(() => ANALYSIS_PATH.exec(pathname)?.[1] ?? null, [pathname]);
  const [context, setContext] = useState<ContextResponse | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ files: SearchFile[]; symbols: SearchSymbol[] }>({ files: [], symbols: [] });
  const [panel, setPanel] = useState<"search" | "history" | null>(null);
  const [recent, setRecent] = useState<HistoryEntry[]>([]);
  const [bookmarks, setBookmarks] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    if (!analysisId) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/workspace/context?analysisId=${encodeURIComponent(analysisId)}`, { cache: "no-store" });
        if (!cancelled && response.ok) setContext((await response.json()) as ContextResponse);
      } catch {
        // Identity is supplementary; a failed read leaves the bar minimal.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [analysisId]);

  useEffect(() => {
    if (!analysisId) return;
    const load = () => {
      setRecent(forAnalysis(readRecent(), analysisId));
      setBookmarks(forAnalysis(readBookmarks(), analysisId));
    };
    const timer = window.setTimeout(load, 0);
    window.addEventListener(HISTORY_EVENT, load);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(HISTORY_EVENT, load);
    };
  }, [analysisId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!analysisId || trimmed.length < 2) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(
            `/api/workspace/search?analysisId=${encodeURIComponent(analysisId)}&q=${encodeURIComponent(trimmed)}`,
            { cache: "no-store" },
          );
          if (!cancelled && response.ok) setResults((await response.json()) as { files: SearchFile[]; symbols: SearchSymbol[] });
        } catch {
          if (!cancelled) setResults({ files: [], symbols: [] });
        }
      })();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [analysisId, query]);

  if (!analysisId) return null;

  const historyList = panel === "history" ? { recent, bookmarks } : null;
  const displayed = query.trim().length >= 2 ? results : { files: [], symbols: [] };

  return (
    <div className="flex min-w-0 items-center gap-2 text-[0.6875rem]">
      {context && (
        <span className="hidden min-w-0 items-center gap-1 lg:flex">
          <Link href={`/analyses/${analysisId}`} className="truncate font-mono text-fg-muted hover:text-fg" title={`${context.repository.owner}/${context.repository.name}`}>
            {context.repository.owner}/{context.repository.name}
          </Link>
          {context.commitSha && (
            <span className="rounded border border-line px-1 font-mono text-[0.625rem] text-fg-muted" title={`Analysed commit ${context.commitSha}`}>
              {context.commitSha.slice(0, 7)}
            </span>
          )}
          {context.stale && (
            <Link href={`/analyses/${context.stale.id}`} className="rounded border border-accent px-1 font-mono text-[0.625rem] text-accent" title="A newer complete analysis exists — open it">
              newer analysis
            </Link>
          )}
        </span>
      )}

      <div className="relative">
        <input
          type="search"
          value={query}
          onFocus={() => setPanel("search")}
          onChange={(event) => {
            setQuery(event.target.value);
            setPanel("search");
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setPanel(null);
          }}
          placeholder="Search files & symbols"
          aria-label="Search the repository"
          className="w-44 rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.6875rem] outline-none placeholder:text-fg-muted focus:border-accent"
        />
        {panel === "search" && query.trim().length >= 2 && (
          <div className="absolute left-0 top-full z-40 mt-1 w-80 overflow-hidden rounded border border-line bg-surface shadow-lg">
            {displayed.files.length === 0 && displayed.symbols.length === 0 && (
              <p className="px-2 py-1.5 text-[0.7rem] text-fg-muted">No matches in the stored index.</p>
            )}
            {displayed.files.map((file) => (
              <Link
                key={file.path}
                href={sourceUrl({ analysisId, path: file.path })}
                onClick={() => setPanel(null)}
                className="block truncate px-2 py-1 font-mono text-[0.7rem] hover:bg-raised"
              >
                {file.path}
              </Link>
            ))}
            {displayed.symbols.map((symbol) => (
              <Link
                key={`${symbol.path}-${symbol.name}`}
                href={sourceUrl({ analysisId, path: symbol.path, symbol: symbol.name })}
                onClick={() => setPanel(null)}
                className="flex items-baseline justify-between gap-2 px-2 py-1 hover:bg-raised"
              >
                <span className="truncate font-mono text-[0.7rem]">{symbol.name}</span>
                <span className="shrink-0 text-[0.6rem] text-fg-muted">{symbol.kind}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="relative">
        <button
          type="button"
          onClick={() => setPanel((current) => (current === "history" ? null : "history"))}
          aria-expanded={panel === "history"}
          className="rounded border border-line px-3 py-0.5 hover:bg-raised"
          title="Bookmarks and recently viewed"
        >
          ★ History
        </button>
        {historyList && (
          <div className="absolute right-0 top-full z-40 mt-1 w-80 rounded border border-line bg-surface p-2 shadow-lg">
            <p className="font-mono text-[0.6rem] uppercase tracking-wider text-fg-muted">Bookmarks</p>
            {historyList.bookmarks.length === 0 ? (
              <p className="mt-0.5 text-[0.68rem] text-fg-muted">No bookmarks yet.</p>
            ) : (
              <ul className="mt-0.5 space-y-0.5">
                {historyList.bookmarks.map((item) => (
                  <li key={`${item.kind}-${item.id}`}>
                    <Link href={item.href} onClick={() => setPanel(null)} className="block truncate text-[0.7rem] hover:text-accent">
                      <span className="font-mono text-[0.6rem] text-fg-muted">{item.kind}</span> {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 font-mono text-[0.6rem] uppercase tracking-wider text-fg-muted">Recently viewed</p>
            {historyList.recent.length === 0 ? (
              <p className="mt-0.5 text-[0.68rem] text-fg-muted">Nothing viewed yet.</p>
            ) : (
              <ul className="mt-0.5 space-y-0.5">
                {historyList.recent.map((item) => (
                  <li key={`${item.kind}-${item.id}`}>
                    <Link href={item.href} onClick={() => setPanel(null)} className="block truncate text-[0.7rem] hover:text-accent">
                      <span className="font-mono text-[0.6rem] text-fg-muted">{item.kind}</span> {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
