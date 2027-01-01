"use client";

import { type ReactNode } from "react";

import { HighlightedCode } from "@/components/ui/shiki-code";
import { WikiDiagram } from "./wiki-diagram";

// The docs reader's markdown. Everything the section bodies use: headings with
// anchors for the outline, tables, lists, blockquotes, fenced code, the
// [[file:path]] / [[symbol:name]] citation chips the generator emits, the
// [source] / [inferred] / [hypothetical] evidence tags, and ```mermaid blocks
// drawn as real diagrams.

export type Heading = { level: number; text: string; id: string };

export function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** The h2/h3 outline of a section body, in document order. */
export function extractHeadings(body: string): Heading[] {
  const out: Heading[] = [];
  let inFence = false;
  for (const line of body.split("\n")) {
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{2,3})\s+(.+)$/.exec(line);
    if (match) out.push({ level: match[1].length, text: match[2].trim(), id: slugify(match[2].trim()) });
  }
  return out;
}

export type MarkdownHandlers = {
  onOpenFile?: (path: string) => void;
  onOpenSymbol?: (name: string) => void;
  onCitation?: (path: string, start: number, end: number) => void;
  onDiagramNode?: (kind: "subsystem" | "symbol", label: string) => void;
};

const INLINE =
  /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[\[(file|symbol):([^\]]+)\]\]|\[([^\]\s:]+\.\w+):(\d+)-(\d+)\]|\[(source|inferred|hypothetical)\]/g;

const TAG_CLASS: Record<string, string> = {
  source: "text-[var(--incoming)]",
  inferred: "text-fg-muted",
  hypothetical: "text-[var(--outgoing)]",
};

function renderInline(text: string, handlers: MarkdownHandlers, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  let key = 0;
  INLINE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const [raw, code, bold, italic, markerKind, markerValue, citePath, citeStart, citeEnd, tag] = match;
    const k = `${keyPrefix}-${key++}`;
    if (code) {
      parts.push(<code key={k} className="rounded bg-raised px-1 font-mono text-[0.85em]">{code}</code>);
    } else if (bold) {
      parts.push(<strong key={k}>{bold}</strong>);
    } else if (italic) {
      parts.push(<em key={k}>{italic}</em>);
    } else if (markerKind) {
      const label = markerValue;
      const isFile = markerKind === "file";
      const handler = isFile ? handlers.onOpenFile : handlers.onOpenSymbol;
      const short = isFile ? label.split("/").slice(-2).join("/") : label;
      parts.push(
        <button
          key={k}
          type="button"
          onClick={() => handler?.(label)}
          title={label}
          className="mx-0.5 inline-flex max-w-full items-baseline gap-1 rounded border border-line px-1 py-px align-baseline font-mono text-[0.72em] text-accent hover:bg-raised"
        >
          <span className="text-fg-muted">{isFile ? "file" : "sym"}</span>
          <span className="truncate">{short}</span>
        </button>,
      );
    } else if (citePath) {
      const parsedPath = citePath;
      const start = Number(citeStart);
      const end = Number(citeEnd);
      const handler = handlers.onCitation ?? handlers.onOpenFile;
      parts.push(
        <button
          key={k}
          type="button"
          onClick={() => (handlers.onOpenFile && !handlers.onCitation ? handlers.onOpenFile(parsedPath) : handler?.(parsedPath, start, end))}
          title={`Open ${parsedPath}:${start}-${end}`}
          className="mx-0.5 rounded border border-line px-1 font-mono text-[0.8em] text-accent hover:bg-raised"
        >
          {parsedPath}:{start}
        </button>,
      );
    } else if (tag) {
      parts.push(
        <span key={k} className={`ml-1 align-baseline font-mono text-[0.65em] uppercase tracking-wide ${TAG_CLASS[tag] ?? "text-fg-muted"}`}>
          {tag}
        </span>,
      );
    } else {
      parts.push(raw);
    }
    last = match.index + raw.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function renderTable(rows: string[], key: string, handlers: MarkdownHandlers): ReactNode {
  const cells = (line: string): string[] =>
    line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  const header = cells(rows[0]);
  const body = rows.slice(2).map(cells);
  return (
    <div key={key} className="my-3 overflow-x-auto rounded border border-line">
      <table className="w-full border-collapse text-[0.8125rem]">
        <thead className="bg-raised">
          <tr>
            {header.map((cell, i) => (
              <th key={i} className="border-b border-line px-2.5 py-1.5 text-left font-semibold">
                {renderInline(cell, handlers, `${key}-h${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, i) => (
            <tr key={i} className="border-b border-line last:border-b-0">
              {row.map((cell, j) => (
                <td key={j} className="px-2.5 py-1.5 align-top">
                  {renderInline(cell, handlers, `${key}-${i}-${j}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WikiMarkdown({ text, handlers = {} }: { text: string; handlers?: MarkdownHandlers }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.startsWith("```")) {
      const language = line.slice(3).trim().toLowerCase();
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith("```")) {
        code.push(lines[index]);
        index++;
      }
      index++;
      const k = `b${key++}`;
      if (language === "mermaid") {
        blocks.push(
          <div key={k} className="my-3">
            <WikiDiagram body={code.join("\n")} onNodeClick={handlers.onDiagramNode} />
          </div>,
        );
      } else {
        blocks.push(
          <pre key={k} className="my-3 overflow-x-auto rounded border border-line bg-surface p-3 font-mono text-xs leading-relaxed">
            <HighlightedCode code={code.join("\n")} language={language || "text"} />
          </pre>,
        );
      }
      continue;
    }
    // A <details> "Relevant source files" block, written verbatim by the
    // wiki prompt in the manner of a generated code wiki.
    if (line.startsWith("<details")) {
      const inner: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith("</details>")) {
        inner.push(lines[index]);
        index++;
      }
      index++;
      const summaryLine = inner.find((entry) => entry.includes("<summary>")) ?? "";
      const summary = summaryLine.replace(/<\/?summary>/g, "").trim();
      const files = inner.filter((entry) => entry.trim() !== "" && entry !== summaryLine);
      const k = `b${key++}`;
      blocks.push(
        <details key={k} className="my-3 rounded border border-line bg-surface px-2 py-1 text-xs">
          <summary className="cursor-pointer text-fg-muted">{summary || "Relevant source files"}</summary>
          <ul className="mt-1 space-y-0.5">
            {files.map((entry, item) => (
              <li key={`${k}-${item}`} className="font-mono">
                {renderInline(entry.replace(/^[-*]\s*/, ""), handlers, `${k}-${item}`)}
              </li>
            ))}
          </ul>
        </details>,
      );
      continue;
    }
    if (line.startsWith("|") && lines[index + 1]?.match(/^\|[\s-|]+\|$/)) {
      const rows: string[] = [];
      while (index < lines.length && lines[index].startsWith("|")) {
        rows.push(lines[index]);
        index++;
      }
      blocks.push(renderTable(rows, `b${key++}`, handlers));
      continue;
    }
    if (line.startsWith("#")) {
      const level = line.match(/^#+/)?.[0].length ?? 1;
      const headingText = line.replace(/^#+\s*/, "");
      const id = slugify(headingText);
      const k = `b${key++}`;
      if (level <= 1) {
        blocks.push(
          <h1 key={k} id={id} className="mb-2 mt-5 scroll-mt-2 text-lg font-semibold tracking-tight">
            {renderInline(headingText, handlers, k)}
          </h1>,
        );
      } else if (level === 2) {
        blocks.push(
          <h2 key={k} id={id} className="mb-1.5 mt-5 scroll-mt-2 border-b border-line pb-1 text-[0.9375rem] font-semibold">
            {renderInline(headingText, handlers, k)}
          </h2>,
        );
      } else if (level === 3) {
        blocks.push(
          <h3 key={k} id={id} className="mb-1 mt-4 scroll-mt-2 text-[0.875rem] font-semibold">
            {renderInline(headingText, handlers, k)}
          </h3>,
        );
      } else {
        blocks.push(
          <h4 key={k} id={id} className="mb-1 mt-3 scroll-mt-2 text-[0.8125rem] font-semibold text-fg-muted">
            {renderInline(headingText, handlers, k)}
          </h4>,
        );
      }
      index++;
      continue;
    }
    if (/^[-*]\s/.test(line) || /^\d+\.\s/.test(line)) {
      const ordered = /^\d+\.\s/.test(line);
      const items: string[] = [];
      while (index < lines.length && (/^[-*]\s/.test(lines[index]) || /^\d+\.\s/.test(lines[index]))) {
        items.push(lines[index].replace(/^([-*]|\d+\.)\s+/, ""));
        index++;
      }
      const k = `b${key++}`;
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={k} className={`my-2 space-y-1 pl-5 leading-relaxed ${ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((item, i) => (
            <li key={i}>{renderInline(item, handlers, `${k}-${i}`)}</li>
          ))}
        </List>,
      );
      continue;
    }
    if (line.startsWith("> ")) {
      blocks.push(
        <blockquote key={`b${key++}`} className="my-2 border-l-2 border-accent/60 pl-3 text-fg-muted">
          {renderInline(line.slice(2), handlers, `b${key}`)}
        </blockquote>,
      );
      index++;
      continue;
    }
    if (line.trim() === "") {
      index++;
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() !== "" &&
      !lines[index].startsWith("```") &&
      !lines[index].startsWith("#") &&
      !lines[index].startsWith("|") &&
      !/^[-*]\s/.test(lines[index]) &&
      !/^\d+\.\s/.test(lines[index]) &&
      !lines[index].startsWith("> ")
    ) {
      paragraph.push(lines[index]);
      index++;
    }
    const k = `b${key++}`;
    blocks.push(
      <p key={k} className="my-2 leading-relaxed">
        {renderInline(paragraph.join("\n"), handlers, k)}
      </p>,
    );
  }
  return <div className="text-[0.875rem] text-fg">{blocks}</div>;
}