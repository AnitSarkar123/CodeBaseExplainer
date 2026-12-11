import type { Parser } from "web-tree-sitter";
import { createTreeSitterParser } from "./static-languages/tree-sitter.ts";

export type PythonGrammar = "python" | "toml";

export function createPythonParser(grammar: PythonGrammar): Promise<Parser> {
  return createTreeSitterParser(grammar);
}
