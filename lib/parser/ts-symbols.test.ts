import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Project } from "ts-morph";

import { extractTsSymbols, tsModuleName } from "./ts-symbols.ts";

function symbolsOf(content: string, path = "src/a.ts"): ReturnType<typeof extractTsSymbols> {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    compilerOptions: { allowJs: true, noLib: true, noResolve: true, types: [] },
  });
  const sourceFile = project.createSourceFile(`/repo/${path}`, content, { overwrite: true });
  return extractTsSymbols(sourceFile, path, path.endsWith(".js") ? "javascript" : "typescript");
}

describe("tsModuleName", () => {
  it("turns the file path into a dotted module name", () => {
    assert.equal(tsModuleName("lib/parser/extract.ts"), "lib.parser.extract");
    assert.equal(tsModuleName("app/page.tsx"), "app.page");
    assert.equal(tsModuleName("scripts/run.mjs"), "scripts.run");
  });
});

describe("extractTsSymbols", () => {
  it("extracts functions with kind, range and export flag", () => {
    const symbols = symbolsOf("export function add(a: number) {\n  return a;\n}\nasync function pull() {}\n");
    assert.deepEqual(
      symbols.map((symbol) => [symbol.name, symbol.kind, symbol.exported]),
      [
        ["add", "function", true],
        ["pull", "async-function", false],
      ],
    );
    assert.equal(symbols[0].location.line, 1);
    assert.equal(symbols[0].location.endLine, 3);
    assert.equal(symbols[0].language, "typescript");
  });

  it("attaches doc comments and excludes them from the line range", () => {
    const symbols = symbolsOf("/** Adds two numbers. */\nexport function add() {}\n");
    assert.equal(symbols.length, 1);
    assert.equal(symbols[0].docComment, "/** Adds two numbers. */");
    assert.equal(symbols[0].location.line, 2, "the range starts at the declaration, not the doc comment");
  });

  it("extracts classes with their methods scoped under the class name", () => {
    const symbols = symbolsOf("export class Handler {\n  handle(req: unknown) {}\n  private stop() {}\n}\n");
    assert.deepEqual(
      symbols.map((symbol) => [symbol.name, symbol.kind]),
      [
        ["Handler", "class"],
        ["handle", "method"],
        ["stop", "method"],
      ],
    );
    const method = symbols[1];
    assert.match(method.qualifiedName, /\.Handler\.handle$/);
    assert.equal(method.exported, true, "a method is exported when its class is");
  });

  it("extracts interfaces and enums", () => {
    const symbols = symbolsOf("export interface Config { timeout: number }\nenum Colour { Red }\n");
    assert.deepEqual(
      symbols.map((symbol) => symbol.kind),
      ["interface", "enum"],
    );
  });

  it("extracts plain variable names and skips destructuring patterns", () => {
    const symbols = symbolsOf("export const limit = 2;\nconst { a, b } = pair();\nlet counter = 0;\n");
    assert.deepEqual(
      symbols.map((symbol) => [symbol.name, symbol.exported]),
      [
        ["limit", true],
        ["counter", false],
      ],
    );
  });

  it("collapses overload declarations to one symbol", () => {
    const symbols = symbolsOf("function read(path: string): void;\nfunction read(fd: number): void;\nfunction read(x: any) {}\n");
    const reads = symbols.filter((symbol) => symbol.name === "read");
    assert.equal(reads.length, 1, "the database keys on (analysis, file, qualified_name)");
  });

  it("labels JavaScript files as javascript", () => {
    const symbols = symbolsOf("function run() {}\n", "src/run.js");
    assert.equal(symbols[0].language, "javascript");
  });

  it("keeps monorepo paths distinct in qualified names", () => {
    const one = symbolsOf("export function go() {}\n", "packages/one/a.ts");
    const two = symbolsOf("export function go() {}\n", "packages/two/a.ts");
    assert.notEqual(one[0].qualifiedName, two[0].qualifiedName);
  });

  it("reports evidence naming the declaration kind", () => {
    const symbols = symbolsOf("export class C {}\n");
    assert.deepEqual(symbols[0].evidence, ["class declaration"]);
  });
});
