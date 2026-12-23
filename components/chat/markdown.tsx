"use client";

import { Fragment, type ReactNode } from "react";

// Streaming-safe markdown: fenced code blocks, headings, lists, blockquotes,
// inline code, bold, italics and citations. Re-parses the accumulated text on
// every frame, which is fine at answer scale and keeps the streaming render
// stateless — no parser state to corrupt mid-word.

import { TOKEN_CLASS, tokenizeLine } from "@/lib/ui/highlight";

function highlightCode(code: string): ReactNode {
  return code.split("\n").map((line, index) => (
    <Fragment key={index}>
      {tokenizeLine(line).map((token, tokenIndex) => (
        <span key={tokenIndex} className={TOKEN_CLASS[token.kind]}>
          {token.text}
        </span>
      ))}
      {"\n"}
    </Fragment>
  ));
}

// `[path:start-end]` citation markers become buttons; everything else is text.
function renderInline(text: string, onCitation?: (path: string, start: number, end: number) => void): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]\s:]+\.\w+:\d+-\d+\])/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const [raw, code, bold, italic, citation] = match;
    if (code) parts.push(<code key={key++} className="rounded bg-raised px-1 font-mono text-[0.85em]">{code.slice(1, -1)}</code>);
    else if (bold) parts.push(<strong key={key++}>{bold.slice(2, -2)}</strong>);
    else if (italic) parts.push(<em key={key++}>{italic.slice(1, -1)}</em>);
    else if (citation) {
      const parsed = /^\[([^\]\s:]+):(\d+)-(\d+)\]$/.exec(citation);
      if (parsed && onCitation) {
        const [, path, start, end] = parsed;
        parts.push(
          <button
            key={key++}
            type="button"
            onClick={() => onCitation(path, Number(start), Number(end))}
            className="rounded border border-line px-1 font-mono text-[0.8em] text-accent hover:bg-raised"
            title={`Open ${path}:${start}-${end}`}
          >
            {path}:{start}
          </button>,
        );
      } else {
        parts.push(raw);
      }
    }
    last = match.index + raw.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function Markdown({ text, onCitation }: { text: string; onCitation?: (path: string, start: number, end: number) => void }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.startsWith("```")) {
      const language = line.slice(3).trim();
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith("```")) {
        code.push(lines[index]);
        index++;
      }
      index++; // closing fence, or end of text mid-stream
      blocks.push(
        <pre key={key++} className="my-2 overflow-x-auto rounded border border-line bg-surface p-3 font-mono text-xs leading-relaxed" data-language={language}>
          {highlightCode(code.join("\n"))}
        </pre>,
      );
      continue;
    }
    if (line.startsWith("#")) {
      const level = line.match(/^#+/)?.[0].length ?? 1;
      blocks.push(
        <p key={key++} className={`mt-3 mb-1 font-semibold ${level === 1 ? "text-sm" : "text-[0.8125rem]"}`}>
          {renderInline(line.replace(/^#+\s*/, ""), onCitation)}
        </p>,
      );
      index++;
      continue;
    }
    if (/^[-*]\s/.test(line) || /^\d+\.\s/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && (/^[-*]\s/.test(lines[index]) || /^\d+\.\s/.test(lines[index]))) {
        items.push(lines[index].replace(/^([-*]|\d+\.)\s*/, ""));
        index++;
      }
      blocks.push(
        <ul key={key++} className="my-1 list-disc space-y-0.5 pl-5">
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, onCitation)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (line.startsWith("> ")) {
      blocks.push(
        <blockquote key={key++} className="my-1 border-l-2 border-line pl-3 text-fg-muted">
          {renderInline(line.slice(2), onCitation)}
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
    while (index < lines.length && lines[index].trim() !== "" && !lines[index].startsWith("```") && !lines[index].startsWith("#") && !/^[-*]\s/.test(lines[index]) && !/^\d+\.\s/.test(lines[index]) && !lines[index].startsWith("> ")) {
      paragraph.push(lines[index]);
      index++;
    }
    blocks.push(
      <p key={key++} className="my-1 leading-relaxed">
        {renderInline(paragraph.join("\n"), onCitation)}
      </p>,
    );
  }
  return <div className="text-[0.8125rem]">{blocks}</div>;
}
