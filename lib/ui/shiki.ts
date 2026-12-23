// Grammar-faithful highlighting via Shiki (dual GitHub themes, dark/light via
// CSS variables), with the regex tokenizer as the instant first paint and the
// fallback when a grammar is missing. One highlighter instance; results cached
// per language + code so a re-render never re-tokenizes.

import type { CSSProperties } from "react";
import { createHighlighter, type Highlighter, type ThemedTokenWithVariants } from "shiki";

import { tokenizeLine, type Token } from "./highlight";

const THEMES = { light: "github-light", dark: "github-dark" } as const;
const LANGS = ["typescript", "javascript", "tsx", "python", "go", "rust", "java", "c", "cpp", "json", "css", "markdown"] as const;

let instance: Promise<Highlighter> | null = null;

function get(): Promise<Highlighter> {
  instance ??= createHighlighter({ themes: Object.values(THEMES), langs: [...LANGS] });
  return instance;
}

export function detectLanguage(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  const byExtension: Record<string, string> = {
    ts: "typescript", tsx: "tsx", mts: "typescript", cts: "typescript",
    js: "javascript", jsx: "tsx", mjs: "javascript", cjs: "javascript",
    py: "python", go: "go", rs: "rust", java: "java",
    c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp",
    json: "json", css: "css", md: "markdown",
  };
  const lang = byExtension[extension] ?? "text";
  return (LANGS as readonly string[]).includes(lang) ? lang : "text";
}

export type StyledToken = { text: string; style: CSSProperties & Record<string, string | undefined>; kind?: Token["kind"] };

const cache = new Map<string, Promise<StyledToken[][]>>();

export function highlightLines(code: string, lang: string): Promise<StyledToken[][]> {
  if (lang === "text") return Promise.resolve(plainLines(code));
  const key = `${lang}\0${code}`;
  let result = cache.get(key);
  if (!result) {
    result = shikiLines(code, lang).catch(() => plainLines(code));
    cache.set(key, result);
  }
  return result;
}

async function shikiLines(code: string, lang: string): Promise<StyledToken[][]> {
  const highlighter = await get();
  const tokens = await highlighter.codeToTokensWithThemes(code, {
    lang: lang as never,
    themes: THEMES,
  });
  return tokens.map((line) =>
    line.map((token: ThemedTokenWithVariants) => ({
      text: token.content,
      style: styleOf(token),
    })),
  );
}

function styleOf(token: ThemedTokenWithVariants): CSSProperties & Record<string, string | undefined> {
  const light = token.variants?.[THEMES.light]?.color;
  const dark = token.variants?.[THEMES.dark]?.color;
  const style: React.CSSProperties & Record<string, string | undefined> = { color: light };
  if (dark !== undefined) style["--shiki-dark"] = dark;
  return style;
}

function plainLines(code: string): StyledToken[][] {
  return code.split(String.fromCharCode(10)).map((line) =>
    tokenizeLine(line).map((token: Token): StyledToken => ({
      text: token.text,
      // The fallback keeps its class-based colours through a data attribute.
      style: {},
      kind: token.kind,
    })),
  );
}
