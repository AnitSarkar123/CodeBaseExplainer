import { Node, type ClassDeclaration, type SourceFile } from "ts-morph";

import type { LanguageId, UnifiedSymbol, UnifiedSymbolKind } from "./types.ts";

// TypeScript and JavaScript symbol extraction. Same contract as the Python and
// static-language parsers: one row per declaration the parser can point at,
// with evidence naming why it believes the symbol exists. Parse-only — this
// never resolves types across files, so it reports what the syntax says and
// nothing more.

// The module name follows the file path the way the Python parser's does:
// directories joined with dots, extension dropped. A TS file has no `__init__`
// or `src` convention to honour, so the path is used as it is.
export function tsModuleName(filePath: string): string {
  return filePath.replace(/\.[cm]?[jt]sx?$/, "").replaceAll("/", ".");
}

// One function/method/interface/class row per (file, qualified name). Overload
// declarations collapse to the first: the database keys symbols on
// (analysis_id, file, qualified_name), so a second row with the same key would
// be refused, not merged.
export function extractTsSymbols(
  sourceFile: SourceFile,
  filePath: string,
  language: Extract<LanguageId, "typescript" | "javascript">,
): UnifiedSymbol[] {
  const symbols: UnifiedSymbol[] = [];
  const seen = new Set<string>();
  const moduleName = tsModuleName(filePath);

  const add = (
    name: string,
    kind: UnifiedSymbolKind,
    line: number,
    endLine: number,
    exported: boolean,
    evidence: string,
    scope: readonly string[] = [],
    docComment: string | undefined = undefined,
  ): void => {
    const qualifiedName = [...scope, name].join(".");
    if (seen.has(qualifiedName)) return;
    seen.add(qualifiedName);
    symbols.push({
      name,
      qualifiedName: `${moduleName}.${qualifiedName}`,
      kind,
      language,
      location: { file: filePath, line, endLine },
      exported,
      evidence: [evidence],
      filePath,
      signature: undefined,
      docComment,
      metadata: {},
    });
  };

  const docOf = (node: { getJsDocs: () => readonly { getText(): string }[] }): string | undefined => {
    const docs = node.getJsDocs();
    return docs.length === 0 ? undefined : docs.map((doc) => doc.getText()).join("\n");
  };

  for (const statement of sourceFile.getStatements()) {
    if (Node.isFunctionDeclaration(statement)) {
      const name = statement.getName();
      if (name === undefined) continue; // `export default function () {}` has nothing to index
      add(
        name,
        statement.isAsync() ? "async-function" : "function",
        statement.getStartLineNumber(),
        statement.getEndLineNumber(),
        statement.isExported(),
        "function declaration",
        [],
        docOf(statement),
      );
    } else if (Node.isClassDeclaration(statement)) {
      const name = statement.getName();
      if (name === undefined) continue; // anonymous class expressions have no searchable name
      const exported = statement.isExported();
      add(
        name,
        "class",
        statement.getStartLineNumber(),
        statement.getEndLineNumber(),
        exported,
        "class declaration",
        [],
        docOf(statement),
      );
      addMembers(name, statement, exported);
    } else if (Node.isInterfaceDeclaration(statement)) {
      add(
        statement.getName(),
        "interface",
        statement.getStartLineNumber(),
        statement.getEndLineNumber(),
        statement.isExported(),
        "interface declaration",
        [],
        docOf(statement),
      );
    } else if (Node.isEnumDeclaration(statement)) {
      add(
        statement.getName(),
        "enum",
        statement.getStartLineNumber(),
        statement.getEndLineNumber(),
        statement.isExported(),
        "enum declaration",
        [],
        docOf(statement),
      );
    } else if (Node.isVariableStatement(statement)) {
      for (const declaration of statement.getDeclarations()) {
        // Only plain names are indexable; `const { a, b } = ...` destructures
        // into patterns with no single name to point at.
        const nameNode = declaration.getNameNode();
        if (!Node.isIdentifier(nameNode)) continue;
        const name = nameNode.getText();
        add(
          name,
          "variable",
          declaration.getStartLineNumber(),
          declaration.getEndLineNumber(),
          statement.isExported(),
          "variable declaration",
        );
      }
    }
  }

  return symbols;

  // A method belongs to its class: scoped under the class name, exported when
  // the class is. Constructors are skipped — they have no searchable name of
  // their own beyond the class they live in.
  function addMembers(className: string, declaration: ClassDeclaration, exported: boolean): void {
    for (const method of declaration.getMethods()) {
      add(
        method.getName(),
        "method",
        method.getStartLineNumber(),
        method.getEndLineNumber(),
        exported,
        "method declaration",
        [className],
        docOf(method),
      );
    }
  }
}
