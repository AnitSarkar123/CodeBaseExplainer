import { getWasmPath } from "tree-sitter-wasm";
import { Language, Parser } from "web-tree-sitter";

export type PythonGrammar = "python" | "toml";

let initialization: Promise<void> | null = null;
const grammars = new Map<PythonGrammar, Promise<Language>>();

export async function createPythonParser(grammar: PythonGrammar): Promise<Parser> {
  initialization ??= Parser.init();
  await initialization;

  let language = grammars.get(grammar);
  if (!language) {
    language = Language.load(getWasmPath(grammar));
    grammars.set(grammar, language);
  }

  const parser = new Parser();
  parser.setLanguage(await language);
  return parser;
}
