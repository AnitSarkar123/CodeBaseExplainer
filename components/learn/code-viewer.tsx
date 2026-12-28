"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

import { TOKEN_CLASS } from "@/lib/ui/highlight";
import { useHighlightedLines } from "@/components/ui/shiki-code";
import type { StyledToken } from "@/lib/ui/shiki";

// The synchronized source pane: the lesson's snippet with the step's lines
// highlighted. Same Shiki pipeline as the rest of the app.

function renderPart(part: StyledToken, index: number): ReactNode {
  if (part.style.color !== undefined || part.style["--shiki-dark"] !== undefined) {
    const style = part.style as CSSProperties & Record<string, string | undefined>;
    return (
      <span key={index} style={part.style} data-dark={style["--shiki-dark"] !== undefined ? "" : undefined}>
        {part.text}
      </span>
    );
  }
  return (
    <span key={index} className={TOKEN_CLASS[(part.kind ?? "plain") as keyof typeof TOKEN_CLASS]}>
      {part.text}
    </span>
  );
}

export function LessonCode({
  source,
  path,
  language,
  highlight,
  reducedMotion,
}: {
  source: string;
  path: string;
  language: string;
  highlight: [number, number];
  reducedMotion: boolean;
}) {
  const { lines } = useHighlightedLines(source, `${path}.${language === "python" ? "py" : language === "ts" ? "ts" : language === "js" ? "js" : "txt"}`);
  const rawLines = source.split("\n");
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [from, to] = highlight;

  // Keep the highlighted range in view when a step changes.
  useEffect(() => {
    const container = scrollerRef.current;
    const target = container?.querySelector<HTMLElement>(`[data-line="${from}"]`);
    if (container && target) {
      const top = target.offsetTop - container.clientHeight / 2;
      container.scrollTo({ top: Math.max(0, top), behavior: reducedMotion ? "auto" : "smooth" });
    }
  }, [from, to, source, reducedMotion]);

  return (
    <div className="flex h-full min-h-0 flex-col border-t border-line bg-surface">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <span className="truncate font-mono text-[0.6875rem] text-fg-muted">{path}</span>
        <span className="shrink-0 font-mono text-[0.625rem] text-fg-muted">
          L{from}
          {to > from ? `–${to}` : ""}
        </span>
      </div>
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-auto py-1 font-mono text-[0.6875rem] leading-5">
        {rawLines.map((text, index) => {
          const lineNumber = index + 1;
          const isHighlighted = lineNumber >= from && lineNumber <= to;
          const parts = lines ? (lines[index] ?? null) : null;
          return (
            <div
              key={lineNumber}
              data-line={lineNumber}
              className={`flex min-w-max items-start px-2 ${
                isHighlighted ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]" : ""
              } ${reducedMotion ? "" : "transition-colors duration-200"}`}
            >
              <span
                className={`sticky left-0 mr-3 w-7 shrink-0 select-none bg-surface pr-2 text-right ${
                  isHighlighted ? "text-accent" : "text-fg-muted/60"
                }`}
              >
                {lineNumber}
              </span>
              <span className="whitespace-pre pr-4">{parts ? parts.map(renderPart) : text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
