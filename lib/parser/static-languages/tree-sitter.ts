import { getWasmPath, type SupportedLanguage } from "tree-sitter-wasm";
import { Language, Parser } from "web-tree-sitter";

let initialization: Promise<void> | null = null;
const grammars = new Map<SupportedLanguage, Promise<Language>>();

export async function createTreeSitterParser(grammar: SupportedLanguage): Promise<Parser> {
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
