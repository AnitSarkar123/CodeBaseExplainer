"use client";

import { useMemo, useState } from "react";
import type { Selection } from "@/lib/graph/highlight";
import type { Relationship, UnifiedSymbol } from "@/lib/parser/types";

const FIRST_PAGE = 100;
const PAGE = 200;

// The whole repository's symbols don't fit in a browser tab, so the list is
// capped and grows on request rather than rendering every row up front.
// shortcut: no virtualization, swap in a windowed list past ~5k symbols.
export function SymbolPanel({
  symbols,
  relationships,
  selection,
  hover,
  onReveal,
  onHover,
}: {
  symbols: UnifiedSymbol[];
  relationships: Relationship[];
  selection: Selection;
  hover: Selection;
  onReveal: (path: string) => void;
  onHover: (hover: Selection) => void;
}) {
  const [tab, setTab] = useState<"symbols" | "relationships">("symbols");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [shown, setShown] = useState(FIRST_PAGE);

  const kinds = useMemo(() => [...new Set(symbols.map((s) => s.kind))].sort(), [symbols]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (tab === "symbols") {
      return symbols.filter(
        (s) =>
          (kind === "" || s.kind === kind) &&
          (needle === "" ||
            s.name.toLowerCase().includes(needle) ||
            s.qualifiedName.toLowerCase().includes(needle) ||
            s.filePath.toLowerCase().includes(needle)),
      );
    }
    return relationships.filter(
      (r) =>
        needle === "" ||
        r.from.toLowerCase().includes(needle) ||
        (r.to ?? "").toLowerCase().includes(needle) ||
        r.filePath.toLowerCase().includes(needle),
    );
  }, [tab, symbols, relationships, kind, query]);

  const page = rows.slice(0, shown);

  return (
    <div className="absolute inset-0 flex flex-col bg-surface text-[11px]">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <div role="tablist" className="flex items-baseline gap-3">
          <Toggle label="Symbols" count={symbols.length} on={tab === "symbols"} onClick={() => setTab("symbols")} />
          <Toggle
            label="Relationships"
            count={relationships.length}
            on={tab === "relationships"}
            onClick={() => setTab("relationships")}
          />
        </div>
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(FIRST_PAGE);
          }}
          autoComplete="off"
          spellCheck={false}
          placeholder="name, path or qualifier"
          aria-label="Filter symbols"
          className="ml-auto h-5 w-56 min-w-0 rounded border border-line bg-canvas px-2 font-mono text-[11px] outline-none placeholder:text-fg-muted focus:border-accent"
        />
        {tab === "symbols" && (
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setShown(FIRST_PAGE);
            }}
            aria-label="Filter by kind"
            className="h-5 rounded border border-line bg-canvas px-1 text-[11px] outline-none"
          >
            <option value="">All kinds</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows.length === 0 ? (
          <p className="px-3 py-2 text-fg-muted">
            {symbols.length === 0 && relationships.length === 0
              ? "This run recorded no symbols."
              : "Nothing matches that filter."}
          </p>
        ) : (
          <table className="w-full border-collapse">
            <thead className="sticky top-0 bg-surface">
              <tr className="h-[22px] border-b border-line text-left text-[10px] text-fg-muted">
                <th className="px-3 font-normal">{tab === "symbols" ? "Symbol" : "Relationship"}</th>
                <th className="px-3 font-normal">{tab === "symbols" ? "Kind" : "Status"}</th>
                <th className="px-3 font-normal">File</th>
              </tr>
            </thead>
            <tbody>
              {page.map((row, i) =>
                "name" in row ? (
                  <Row
                    key={`${row.filePath}:${row.qualifiedName}:${row.location.line}:${i}`}
                    primary={row.name}
                    secondary={row.kind}
                    file={row.filePath}
                    line={row.location.line}
                    selection={selection}
                    hover={hover}
                    onReveal={onReveal}
                    onHover={onHover}
                  />
                ) : (
                  <Row
                    key={`${row.filePath}:${row.from}:${row.to ?? ""}:${row.location.line}:${i}`}
                    primary={row.to === null ? `${row.from} → ?` : `${row.from} → ${row.to}`}
                    secondary={row.status}
                    file={row.filePath}
                    line={row.location.line}
                    selection={selection}
                    hover={hover}
                    onReveal={onReveal}
                    onHover={onHover}
                  />
                ),
              )}
            </tbody>
          </table>
        )}
        {rows.length > page.length && (
          <button
            type="button"
            onClick={() => setShown(shown + PAGE)}
            className="w-full border-t border-line px-3 py-1.5 text-left text-fg-muted hover:bg-raised"
          >
            Show {Math.min(PAGE, rows.length - page.length)} more of {rows.length - page.length} remaining
          </button>
        )}
      </div>
    </div>
  );
}

function Row({
  primary,
  secondary,
  file,
  line,
  selection,
  hover,
  onReveal,
  onHover,
}: {
  primary: string;
  secondary: string;
  file: string;
  line: number;
  selection: Selection;
  hover: Selection;
  onReveal: (path: string) => void;
  onHover: (hover: Selection) => void;
}) {
  const selected = selection?.kind === "file" && selection.path === file;
  const hovered = hover?.kind === "file" && hover.path === file;
  return (
    <tr
      onClick={() => onReveal(file)}
      onMouseEnter={() => onHover({ kind: "file", path: file })}
      onMouseLeave={() => onHover(null)}
      className={`h-[22px] cursor-pointer font-mono ${
        selected ? "bg-accent/15 shadow-[inset_2px_0_0_var(--accent)]" : hovered ? "bg-raised" : "hover:bg-raised"
      }`}
    >
      <td className="max-w-0 truncate px-3" title={primary}>
        {primary}
      </td>
      <td className="px-3 text-fg-muted">{secondary}</td>
      <td className="max-w-0 truncate px-3 text-fg-muted" title={`${file}:${line}`}>
        {file}
        <span className="tabular-nums">:{line}</span>
      </td>
    </tr>
  );
}

function Toggle({ label, count, on, onClick }: { label: string; count: number; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={`-mb-px border-b pb-1 ${on ? "border-accent text-fg" : "border-transparent text-fg-muted hover:text-fg"}`}
    >
      {label}
      <span className="ml-1 text-fg-muted tabular-nums">{count}</span>
    </button>
  );
}
