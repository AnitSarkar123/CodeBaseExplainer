// A compact tokenizer highlighter — no dependency, dark/light via tokens.
// Deliberately not Shiki: correct-enough keyword/string/comment/number colouring
// for a read-only viewer, ~100 lines instead of a WASM grammar for 68 languages.
// Swap for Shiki later if fidelity matters more than bundle size.

const KEYWORDS: Record<string, ReadonlySet<string>> = {};
const COMMON = new Set([
  "function", "return", "if", "else", "for", "while", "class", "const", "let", "var", "new", "import", "export",
  "from", "default", "extends", "implements", "interface", "type", "enum", "async", "await", "try", "catch",
  "throw", "switch", "case", "break", "continue", "public", "private", "protected", "static", "void", "null",
  "undefined", "true", "false", "this", "super", "typeof", "instanceof", "in", "of", "do", "yield", "delete",
  "def", "elif", "lambda", "pass", "with", "as", "not", "and", "or", "None", "True", "False", "self", "raise",
  "fn", "impl", "struct", "trait", "pub", "mut", "match", "use", "mod", "where", "dyn", "let", "package",
  "func", "go", "defer", "chan", "select", "range", "struct", "map", "nil", "include", "namespace", "using",
  "template", "typename", "const", "constexpr", "auto", "struct", "union", "sizeof", "switch",
]);
KEYWORDS.common = COMMON;

export type Token = { text: string; kind: "plain" | "keyword" | "string" | "comment" | "number" | "type" };

export function tokenizeLine(line: string): Token[] {
  const tokens: Token[] = [];
  let current = "";
  let index = 0;
  const flush = (kind: Token["kind"] = "plain") => {
    if (current !== "") tokens.push({ text: current, kind });
    current = "";
  };
  while (index < line.length) {
    const rest = line.slice(index);
    // Comments: //, /* open, #, -- (sql/lua)
    const comment = /^(\/\/.*|\/\*.*?(?:\*\/|$)|#.*|--.*)/.exec(rest);
    if (comment) {
      flush();
      tokens.push({ text: comment[0], kind: "comment" });
      index += comment[0].length;
      continue;
    }
    // Strings: '…', "…", `…`
    const string = /^(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)/.exec(rest);
    if (string) {
      flush();
      tokens.push({ text: string[0], kind: "string" });
      index += string[0].length;
      continue;
    }
    // Numbers
    const number = /^(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest);
    if (number) {
      flush();
      tokens.push({ text: number[0], kind: "number" });
      index += number[0].length;
      continue;
    }
    // Words: keywords vs Capitalised type names
    const word = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (word) {
      flush();
      const text = word[0];
      const kind: Token["kind"] = COMMON.has(text) ? "keyword" : /^[A-Z]/.test(text) ? "type" : "plain";
      tokens.push({ text, kind });
      index += text.length;
      continue;
    }
    current += line[index];
    index++;
  }
  flush();
  return tokens;
}

export const TOKEN_CLASS: Record<Token["kind"], string> = {
  plain: "",
  keyword: "text-accent",
  string: "text-emerald-600 dark:text-emerald-400",
  comment: "text-fg-muted italic",
  number: "text-amber-600 dark:text-amber-400",
  type: "text-sky-600 dark:text-sky-400",
};
