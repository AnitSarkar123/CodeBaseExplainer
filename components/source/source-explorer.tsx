"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { useHighlightedLines } from "@/components/ui/shiki-code";
import { TOKEN_CLASS, tokenizeLine } from "@/lib/ui/highlight";
import { callTool } from "@/lib/ui/tool-client";
import { openChat } from "@/lib/ui/chat-url";
import { WorkspaceActions } from "@/components/workspace-actions";
import { sourceUrl } from "@/lib/workspace/links";

// The source explorer: searchable file tree, read-only viewer with grammar
// highlighting (Shiki, falling back to the fast tokenizer for first paint),
// symbol outline, definition/reference navigation and dependency panels.
// Everything comes from the same read-only tools the chat agent uses.

type SymbolHit = { name: string; qualifiedName: string; kind: string; language: string; path: string; startLine: number | null; endLine: number | null; exported: boolean; hasDocComment: boolean };
type SourceLines = { path: string; startLine: number; endLine: number; lines: { line: number; text: string }[]; truncated: boolean };
type ReferenceHit = { kind: string; status: string; from: string; to: string | null; language: string; path: string; line: number | null; evidence: string };
type ReachResult = { start: string; depth: number; steps: string[][]; beyond: number; truncated: boolean };
type CallEdge = { from: string; to: string; status: string; path: string; line: number | null };

export function SourceExplorer({ analysisId }: { analysisId: string }) {
  const params = useSearchParams();
  const initialPath = params.get("path") ?? "";
  const startParam = Number(params.get("start") ?? "0");
  const endParam = Number(params.get("end") ?? "0");

  const [paths, setPaths] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [path, setPath] = useState(initialPath);
  const [source, setSource] = useState<SourceLines | null>(null);
  const [symbols, setSymbols] = useState<SymbolHit[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(params.get("symbol"));
  const [highlight, setHighlight] = useState<{ start: number; end: number } | null>(
    startParam > 0 && endParam >= startParam ? { start: startParam, end: endParam } : null,
  );
  const [references, setReferences] = useState<ReferenceHit[] | null>(null);
  const [dependencies, setDependencies] = useState<ReachResult | null>(null);
  const [dependents, setDependents] = useState<ReachResult | null>(null);
  const [calls, setCalls] = useState<{ callers: CallEdge[]; callees: CallEdge[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(
    async (target: string, range?: { start: number; end: number }) => {
      setPath(target);
      setError(null);
      setSource(null);
      setSymbols([]);
      const [file, symbolList] = await Promise.all([
        callTool<SourceLines>(analysisId, "read_file", { path: target, maxLines: 2000 }),
        callTool<{ items: SymbolHit[] }>(analysisId, "list_symbols", { path: target }),
      ]);
      if (!file.ok) {
        setError(file.error.message);
        return;
      }
      setSource(file.data);
      if (symbolList.ok) setSymbols(symbolList.data.items);
      if (range) setHighlight(range);
      // Keep the URL shareable: a citation or a graph click lands here.
      const query = new URLSearchParams({ path: target });
      if (range) {
        query.set("start", String(range.start));
        query.set("end", String(range.end));
      }
      window.history.replaceState(null, "", `?${query.toString()}`);
    },
    [analysisId],
  );

  useEffect(() => {
    void (async () => {
      const listing = await callTool<{ items: { path: string }[] }>(analysisId, "list_files", { limit: 200 });
      if (listing.ok) {
        setPaths(listing.data.items.map((item) => item.path));
        if (initialPath) await open(initialPath, startParam > 0 ? { start: startParam, end: endParam } : undefined);
      } else {
        setError(listing.error.message);
      }
    })();
  }, [analysisId, initialPath, startParam, endParam, open]);

  const visiblePaths = useMemo(() => {
    const needle = filter.toLowerCase();
    const list = needle === "" ? paths : paths.filter((candidate) => candidate.toLowerCase().includes(needle));
    return list.slice(0, 300);
  }, [paths, filter]);

  async function showReferences(symbol: string) {
    setSelectedSymbol(symbol);
    const result = await callTool<{ items: ReferenceHit[] }>(analysisId, "find_references", { symbol });
    setReferences(result.ok ? result.data.items : []);
  }

  async function showGraph(kind: "get_dependencies" | "get_dependents" | "find_callers" | "find_callees", target: string) {
    const result = await callTool<ReachResult & { items?: CallEdge[] }>(
      analysisId,
      kind,
      kind.startsWith("get_") ? { path: target, depth: 2 } : { symbol: target },
    );
    if (!result.ok) return;
    if (kind === "get_dependencies") setDependencies(result.data);
    else if (kind === "get_dependents") setDependents(result.data);
    else {
      const edges = result.data.items ?? [];
      setCalls((previous) => ({
        callers: kind === "find_callers" ? edges : previous?.callers ?? [],
        callees: kind === "find_callees" ? edges : previous?.callees ?? [],
      }));
    }
  }

  function askAbout(selection: string) {
    openChat(selection);
  }

  return (
    <div className="flex h-full min-h-0 flex-1">
      {/* File tree */}
      <aside className="flex w-64 min-w-0 shrink-0 flex-col border-r border-line" aria-label="Repository files">
        <div className="border-b border-line p-2">
          <input
            id="file-search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter files (press /)"
            aria-label="Filter files"
            className="w-full rounded border border-line bg-surface px-2 py-1 font-mono text-xs outline-none focus:border-accent"
          />
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto font-mono text-xs" role="listbox" aria-label="Files">
          {visiblePaths.map((candidate) => (
            <li key={candidate}>
              <button
                type="button"
                role="option"
                aria-selected={candidate === path}
                onClick={() => void open(candidate)}
                className={`block w-full truncate px-2 py-1 text-left hover:bg-raised ${candidate === path ? "bg-raised text-accent" : ""}`}
              >
                {candidate}
              </button>
            </li>
          ))}
          {visiblePaths.length === 0 && <li className="px-2 py-1 text-fg-muted">no files match</li>}
        </ul>
      </aside>

      {/* Viewer */}
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Source viewer">
        {error && <p className="border-b border-line p-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
        {source ? (
          <>
            <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
              <span className="truncate font-mono text-xs text-fg-muted">{source.path}</span>
              <div className="flex shrink-0 gap-1">
                <button type="button" onClick={() => askAbout(`file:${source.path}`)} className="rounded border border-line px-2 py-0.5 text-xs hover:bg-raised">
                  Ask AI
                </button>
                <button type="button" onClick={() => void showGraph("get_dependencies", source.path)} className="rounded border border-line px-2 py-0.5 text-xs hover:bg-raised">
                  Deps
                </button>
                <button type="button" onClick={() => void showGraph("get_dependents", source.path)} className="rounded border border-line px-2 py-0.5 text-xs hover:bg-raised">
                  Used by
                </button>
              </div>
            </header>
            <div className="flex items-center gap-2 border-b border-line px-3 py-1">
              <WorkspaceActions
                target={{ analysisId, path: source.path, symbol: selectedSymbol ?? undefined }}
                history={{
                  kind: selectedSymbol ? "symbol" : "file",
                  id: selectedSymbol ?? source.path,
                  label: selectedSymbol ?? source.path,
                  href: sourceUrl({ analysisId, path: source.path, symbol: selectedSymbol ?? undefined }),
                }}
              />
            </div>
            <div className="flex min-h-0 flex-1">
              <CodeBody source={source} highlight={highlight} />

              {/* Outline + graph rail */}
              <aside className="w-72 shrink-0 overflow-y-auto border-l border-line p-2 text-xs" aria-label="Outline and navigation">
                <h2 className="mb-1 font-semibold">Symbols</h2>
                {symbols.length === 0 && <p className="text-fg-muted">none stored for this file</p>}
                <ul className="space-y-0.5">
                  {symbols.map((symbol) => (
                    <li key={symbol.qualifiedName}>
                      <button
                        type="button"
                        onClick={() => {
                          if (symbol.startLine === null) return;
                          setHighlight({ start: symbol.startLine, end: symbol.endLine ?? symbol.startLine });
                          document.getElementById(`L${symbol.startLine}`)?.scrollIntoView({ block: "center" });
                          void showReferences(symbol.qualifiedName);
                        }}
                        className="flex w-full items-baseline justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-raised"
                      >
                        <span className={`truncate font-mono ${selectedSymbol === symbol.qualifiedName ? "text-accent" : ""}`}>{symbol.name}</span>
                        <span className="shrink-0 text-fg-muted">{symbol.kind}</span>
                      </button>
                    </li>
                  ))}
                </ul>

                {references !== null && (
                  <>
                    <h2 className="mt-3 mb-1 font-semibold">References</h2>
                    {references.length === 0 && <p className="text-fg-muted">none stored</p>}
                    <ul className="space-y-0.5">
                      {references.map((reference, index) => (
                        <li key={index}>
                          <button
                            type="button"
                            onClick={() => reference.path && void open(reference.path, reference.line ? { start: reference.line, end: reference.line } : undefined)}
                            className="block w-full truncate rounded px-1 py-0.5 text-left font-mono hover:bg-raised"
                            title={`${reference.kind} ${reference.status}`}
                          >
                            {reference.path || reference.from}
                            {reference.line !== null && `:${reference.line}`}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}

                {(dependencies || dependents || calls) && (
                  <>
                    <h2 className="mt-3 mb-1 font-semibold">Graph</h2>
                    {dependencies && <GraphList title="Imports (dependencies)" result={dependencies} onOpen={(target) => void open(target)} />}
                    {dependents && <GraphList title="Imported by (dependents)" result={dependents} onOpen={(target) => void open(target)} />}
                    {calls && (
                      <>
                        <EdgeList title="Callers" edges={calls.callers} onOpen={(target, line) => void open(target, { start: line, end: line })} />
                        <EdgeList title="Callees" edges={calls.callees} onOpen={(target, line) => void open(target, { start: line, end: line })} />
                      </>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={() => askAbout(selectedSymbol ? `symbol:${selectedSymbol}` : `file:${source.path}`)}
                  className="mt-3 w-full rounded border border-accent px-2 py-1 text-accent hover:bg-raised"
                >
                  Ask AI about {selectedSymbol ? "this symbol" : "this file"}
                </button>
              </aside>
            </div>
            {source.truncated && (
              <footer className="border-t border-line px-3 py-1 text-xs text-fg-muted">
                Showing the first {source.lines.length} lines — the viewer is capped, use Ask AI with a line range for more.
              </footer>
            )}
          </>
        ) : (
          <p className="p-4 text-sm text-fg-muted">{error ?? "pick a file from the tree"}</p>
        )}
      </section>
    </div>
  );
}

function CodeBody({ source, highlight }: { source: SourceLines; highlight: { start: number; end: number } | null }) {
  const code = source.lines.map((line) => line.text).join("\n");
  const { lines } = useHighlightedLines(code, source.path);
  const offset = source.startLine - 1;
  return (
    <ol className="min-w-0 flex-1 overflow-auto font-mono text-xs leading-[1.55]">
      {source.lines.map((line) => {
        const inRange = highlight !== null && line.line >= highlight.start && line.line <= highlight.end;
        return (
          <li key={line.line} className={`flex ${inRange ? "bg-accent/15" : ""}`} id={`L${line.line}`}>
            <span className="w-12 shrink-0 select-none border-r border-line pr-2 text-right text-fg-muted">{line.line}</span>
            <code className="whitespace-pre pl-2">
              <LineCode text={line.text} tokens={lines ? lines[line.line - 1 - offset] : undefined} />
            </code>
          </li>
        );
      })}
    </ol>
  );
}

function LineCode({ text, tokens }: { text: string; tokens: { text: string; style: React.CSSProperties & Record<string, string | undefined>; kind?: string }[] | undefined }) {
  if (tokens === undefined) {
    return (
      <>
        {tokenizeLine(text).map((token, index) => (
          <span key={index} className={TOKEN_CLASS[token.kind]}>
            {token.text}
          </span>
        ))}
      </>
    );
  }
  return (
    <>
      {tokens.map((token, index) => (
        <span key={index} style={token.style} data-dark={token.style["--shiki-dark"] !== undefined ? "" : undefined}>
          {token.text}
        </span>
      ))}
    </>
  );
}

function GraphList({ title, result, onOpen }: { title: string; result: ReachResult; onOpen: (path: string) => void }) {
  const files = result.steps.flat();
  return (
    <div className="mb-2">
      <p className="text-fg-muted">{title}</p>
      {files.length === 0 && <p className="text-fg-muted">none stored</p>}
      <ul className="space-y-0.5">
        {files.slice(0, 20).map((file) => (
          <li key={file}>
            <button type="button" onClick={() => onOpen(file)} className="block w-full truncate rounded px-1 py-0.5 text-left font-mono hover:bg-raised">
              {file}
            </button>
          </li>
        ))}
      </ul>
      {result.beyond > 0 && <p className="text-fg-muted">+{result.beyond} further out (depth cap)</p>}
    </div>
  );
}

function EdgeList({ title, edges, onOpen }: { title: string; edges: CallEdge[]; onOpen: (path: string, line: number) => void }) {
  return (
    <div className="mb-2">
      <p className="text-fg-muted">{title}</p>
      {edges.length === 0 && <p className="text-fg-muted">none stored</p>}
      <ul className="space-y-0.5">
        {edges.slice(0, 20).map((edge, index) => (
          <li key={index}>
            <button
              type="button"
              onClick={() => edge.path && onOpen(edge.path, edge.line ?? 1)}
              className="block w-full truncate rounded px-1 py-0.5 text-left font-mono hover:bg-raised"
              title={edge.status}
            >
              {edge.from.split(".").slice(-2).join(".")} → {edge.path}
              {edge.line !== null ? `:${edge.line}` : ""}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
