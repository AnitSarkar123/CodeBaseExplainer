"use client";

import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { TOKEN_CLASS, tokenizeLine } from "@/lib/ui/highlight";
import { detectLanguage, highlightLines, type StyledToken } from "@/lib/ui/shiki";

// Shared Shiki rendering. First paint uses the fast tokenizer (class colours),
// then the grammar-faithful pass swaps in when it resolves — the viewer never
// blocks on WASM grammars.

type RenderToken = { text: string; style: CSSProperties & Record<string, string | undefined>; kind?: string };
function renderTokens(tokens: RenderToken[] | undefined, index: number): ReactNode {
  if (tokens === undefined) return null;
  return (
    <Fragment key={index}>
      {tokens.map((token, tokenIndex) => {
        if (token.style.color !== undefined || token.style["--shiki-dark"] !== undefined) {
          return (
            <span key={tokenIndex} style={token.style} data-dark={token.style["--shiki-dark"] !== undefined ? "" : undefined}>
              {token.text}
            </span>
          );
        }
        return (
          <span key={tokenIndex} className={TOKEN_CLASS[(token.kind ?? "plain") as keyof typeof TOKEN_CLASS]}>
            {token.text}
          </span>
        );
      })}
    </Fragment>
  );
}

/** Per-line tokens for the source viewer. Plain immediately, Shiki once ready. */
export function useHighlightedLines(code: string, path: string): { lines: StyledToken[][] | null; language: string } {
  const language = useMemo(() => detectLanguage(path), [path]);
  // The result carries the code it was computed from, so a stale resolve can
  // never colour a different file, and no state is set synchronously.
  const [result, setResult] = useState<{ code: string; lines: StyledToken[][] } | null>(null);
  useEffect(() => {
    if (language === "text" || code === "") return;
    let cancelled = false;
    void highlightLines(code, language).then((lines) => {
      if (!cancelled) setResult({ code, lines });
    });
    return () => {
      cancelled = true;
    };
  }, [code, language]);
  return { lines: result && result.code === code ? result.lines : null, language };
}

/** A complete code block: plain first paint, Shiki when it lands. */
export function HighlightedCode({ code, language }: { code: string; language: string }) {
  const { lines } = useHighlightedLines(code, `x.${language === "text" ? "txt" : language}`);
  if (lines === null) {
    return (
      <>
        {code.split("\n").map((line, index) => (
          <Fragment key={index}>
            {tokenizePlain(line)}
            {"\n"}
          </Fragment>
        ))}
      </>
    );
  }
  return (
    <>
      {lines.map((tokens, index) => (
        <Fragment key={index}>
          {renderTokens(tokens, index)}
          {"\n"}
        </Fragment>
      ))}
    </>
  );
}

function tokenizePlain(line: string): ReactNode {
  return tokenizeLine(line).map((token, index) => (
    <span key={index} className={TOKEN_CLASS[token.kind]}>
      {token.text}
    </span>
  ));
}
