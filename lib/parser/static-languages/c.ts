import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Node } from "web-tree-sitter";
import { dedupeEdges } from "../graph.ts";
import type { CandidateFile } from "../walk.ts";
import { createTreeSitterParser } from "./tree-sitter.ts";
import type { StaticLanguageResult } from "./types.ts";

type IncludeDirectory = { base: string; directory: string };
type CompileCommand = { file: string; includeDirectories: string[] };
type IncludeDirective = { specifier: string; quoted: boolean; line: number };
type CMakeContext = { base: string; projectRoot: string; calls: { name: string; args: string[] }[] };

const EMPTY_COUNTS = { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 };
const C_STANDARD_HEADERS = new Set([
  "assert.h", "complex.h", "ctype.h", "errno.h", "fenv.h", "float.h", "inttypes.h",
  "iso646.h", "limits.h", "locale.h", "math.h", "setjmp.h", "signal.h", "stdalign.h",
  "stdarg.h", "stdatomic.h", "stdbool.h", "stddef.h", "stdint.h", "stdio.h", "stdlib.h",
  "stdnoreturn.h", "string.h", "tgmath.h", "threads.h", "time.h", "uchar.h", "wchar.h",
  "wctype.h",
]);

export async function parseC(
  root: string,
  candidates: readonly CandidateFile[],
): Promise<StaticLanguageResult> {
  const cFiles = candidates.filter((candidate) =>
    isSafeRepositoryPath(candidate.path) &&
    (candidate.path.endsWith(".c") || candidate.path.endsWith(".h")),
  );
  const pathSet = new Set(cFiles.map((candidate) => candidate.path));
  const configuration = readConfiguration(root, cFiles);
  const parser = await createTreeSitterParser("c");
  const paths: string[] = [];
  const symbols: StaticLanguageResult["symbols"] = [];
  const skipped: StaticLanguageResult["skipped"] = [];
  const edges: StaticLanguageResult["edges"] = [];
  const unresolvedReferences: StaticLanguageResult["unresolvedReferences"] = [];
  const relationships: StaticLanguageResult["relationships"] = [];
  const externalReferences: StaticLanguageResult["externalReferences"] = [];
  const imports = { ...EMPTY_COUNTS };
  const external = { package: 0, builtin: 0, "outside-root": 0 };
  const unresolvedByReason: StaticLanguageResult["coverage"]["unresolvedByReason"] = {};

  try {
    for (const candidate of cFiles) {
      const tree = parser.parse(candidate.content);
      if (!tree) {
        skipped.push({
          path: candidate.path,
          reason: "syntax-error",
          detail: "Tree-sitter did not return a syntax tree.",
        });
        continue;
      }

      try {
        if (tree.rootNode.hasError) {
          skipped.push({
            path: candidate.path,
            reason: "syntax-error",
            detail: "The C syntax tree contains errors; partial results were omitted.",
          });
          continue;
        }

        paths.push(candidate.path);
        collectSymbols(tree.rootNode, candidate.path, symbols);
        for (const directive of collectIncludes(tree.rootNode)) {
          imports.seen++;
          const matches = resolveInclude(
            candidate,
            directive,
            configuration,
            pathSet,
          );
          if (matches.length === 1) {
            const target = matches[0];
            if (!target) continue;
            imports.internal++;
            edges.push({
              source: candidate.path,
              target,
              kind: "import",
              typeOnly: false,
              specifier: directive.specifier,
              line: directive.line,
            });
          } else if (matches.length === 0 && !directive.quoted && C_STANDARD_HEADERS.has(directive.specifier)) {
            imports.external++;
            external.builtin++;
            externalReferences.push({
              from: candidate.path,
              specifier: directive.specifier,
              line: directive.line,
              kind: "builtin",
            });
          } else {
            const status = matches.length > 1 ? "ambiguous" : "unresolved";
            const reason = matches.length > 1
              ? "ambiguous-language-reference"
              : "unresolved-include";
            imports.unresolved++;
            unresolvedByReason[reason] = (unresolvedByReason[reason] ?? 0) + 1;
            unresolvedReferences.push({
              from: candidate.path,
              specifier: directive.specifier,
              status,
              reason,
              location: { file: candidate.path, line: directive.line, endLine: null },
            });
          }
        }
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }

  return {
    language: "c",
    files: paths,
    skipped,
    edges: dedupeEdges(edges),
    symbols,
    relationships,
    unresolvedReferences,
    externalReferences,
    packages: configuration.packages,
    coverage: {
      imports,
      external,
      unresolvedByReason,
    },
  };
}

function collectSymbols(
  root: Node,
  file: string,
  symbols: StaticLanguageResult["symbols"],
): void {
  const visit = (node: Node): void => {
    if (node.type === "type_definition") {
      const struct = node.namedChildren.find((child) => child.type === "struct_specifier");
      const tag = struct?.namedChildren.find((child) => child.type === "type_identifier")?.text;
      const alias = node.namedChildren.filter((child) => child.type === "type_identifier").at(-1)?.text;
      if (alias && alias !== tag) {
        symbols.push({
          name: alias,
          qualifiedName: alias,
          kind: "class",
          language: "c",
          location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
          exported: false,
          evidence: [node.text],
          filePath: file,
          signature: undefined,
          docComment: undefined,
          metadata: {},
        });
      }
    } else if (node.type === "struct_specifier") {
      const name = node.namedChildren.find((child) => child.type === "type_identifier")?.text;
      if (name) {
        symbols.push({
          name,
          qualifiedName: name,
          kind: "class",
          language: "c",
          location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
          exported: false,
          evidence: [node.text],
          filePath: file,
          signature: undefined,
          docComment: undefined,
          metadata: {},
        });
      }
    } else if (node.type === "function_definition") {
      const declarator = node.childForFieldName("declarator");
      const name = declarator ? functionName(declarator) : null;
      if (name) {
        symbols.push({
          name,
          qualifiedName: name,
          kind: "function",
          language: "c",
          location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
          exported: !node.namedChildren.some((child) => child.type === "storage_class_specifier" && child.text === "static"),
          evidence: [node.text],
          filePath: file,
          signature: undefined,
          docComment: undefined,
          metadata: {},
        });
      }
    } else if (node.type === "declaration" && isFileScope(node)) {
      const declarator = node.childForFieldName("declarator");
      if (declarator?.type === "function_declarator") {
        const name = functionName(declarator);
        if (name) {
          symbols.push({
            name,
            qualifiedName: name,
            kind: "function",
            language: "c",
            location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
            exported: !node.namedChildren.some((child) =>
              child.type === "storage_class_specifier" && child.text === "static",
            ),
            evidence: [node.text],
            filePath: file,
            signature: undefined,
            docComment: undefined,
            metadata: {},
          });
        }
      }
    }

    for (const child of node.namedChildren) visit(child);
  };

  visit(root);
}

function isFileScope(node: Node): boolean {
  let parent = node.parent;
  while (parent && parent.type !== "translation_unit") {
    if (parent.type === "compound_statement" || parent.type === "field_declaration_list") return false;
    parent = parent.parent;
  }
  return parent?.type === "translation_unit";
}

function functionName(node: Node): string | null {
  if (node.type === "identifier") return node.text;
  const declarator = node.childForFieldName("declarator");
  if (declarator) return functionName(declarator);
  return node.namedChildren.map(functionName).find((name) => name !== null) ?? null;
}

function collectIncludes(root: Node): IncludeDirective[] {
  const includes: IncludeDirective[] = [];
  const visit = (node: Node): void => {
    if (node.type === "preproc_include") {
      const literal = node.namedChildren.find((child) =>
        child.type === "string_literal" || child.type === "system_lib_string",
      );
      const literalText = literal?.text ?? "";
      const quoted = literalText.startsWith('"') && literalText.endsWith('"');
      const system = literalText.startsWith("<") && literalText.endsWith(">");
      const specifier = quoted || system
        ? literalText.slice(1, -1)
        : (literal?.text ?? node.namedChildren[0]?.text ?? node.text).trim();
      includes.push({
        specifier,
        quoted,
        line: node.startPosition.row + 1,
      });
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(root);
  return includes;
}

function resolveInclude(
  candidate: CandidateFile,
  directive: IncludeDirective,
  configuration: ParsedConfiguration,
  pathSet: ReadonlySet<string>,
): string[] {
  if (!directive.specifier || directive.specifier.includes("$(") || directive.specifier.includes("${")) {
    return [];
  }

  const includeDirectories = configuration.cmakeDirectories
    .filter((entry) => isWithin(candidate.path, entry.base))
    .map((entry) => entry.directory);
  includeDirectories.push(...(configuration.targetIncludeDirectories.get(candidate.path) ?? []));
  const command = configuration.compileCommands.find((entry) => entry.file === candidate.path);
  if (command) includeDirectories.push(...command.includeDirectories);

  const searchDirectories = directive.quoted
    ? [path.posix.dirname(candidate.path), ...includeDirectories]
    : includeDirectories;
  const matches = new Set<string>();
  for (const directory of searchDirectories) {
    const target = normalizeRepoPath(path.posix.join(directory, directive.specifier));
    if (target && pathSet.has(target)) matches.add(target);
  }

  return [...matches].sort((a, b) => a.localeCompare(b));
}

type ParsedConfiguration = {
  cmakeDirectories: IncludeDirectory[];
  compileCommands: CompileCommand[];
  targetIncludeDirectories: Map<string, string[]>;
  packages: StaticLanguageResult["packages"];
};

function readConfiguration(root: string, candidates: readonly CandidateFile[]): ParsedConfiguration {
  root = path.resolve(root);
  const cmakeFiles = readCMakeFiles(root, candidates);
  const contexts: CMakeContext[] = Object.entries(cmakeFiles).map(([file, contents]) => ({
    base: normalizeRepoPath(path.posix.dirname(toPosix(file))) ?? ".",
    projectRoot: ".",
    calls: cmakeCalls(contents),
  }));
  const projectRoots = contexts
    .filter((context) => context.calls.some((call) => call.name === "project"))
    .map((context) => context.base);
  for (const context of contexts) {
    context.projectRoot = projectRoots
      .filter((directory) => isWithin(context.base, directory))
      .sort((a, b) => b.length - a.length)[0] ?? ".";
  }

  const cmakeDirectories: IncludeDirectory[] = [];
  const targetSources = new Map<string, Set<string>>();
  const targetIncludeDirectories = new Map<string, string[]>();
  const packages: StaticLanguageResult["packages"] = [];
  for (const context of contexts) {
    for (const call of context.calls) {
      if (call.name === "project") {
        const name = call.args.find((argument) => !argument.startsWith("VERSION") && !argument.startsWith("LANGUAGES"));
        if (name && !packages.some((item) => item.path === context.base && item.name === name)) {
          packages.push({
            path: context.base,
            language: "c",
            name,
            frameworks: [],
            entryPoints: [],
          });
        }
      }
      if (call.name === "include_directories") {
        for (const argument of call.args.flatMap((arg) => arg.split(";"))) {
          if (["SYSTEM", "BEFORE", "AFTER"].includes(argument.toUpperCase())) continue;
          const expanded = expandCMakePath(argument, context.base, context.projectRoot);
          if (expanded) cmakeDirectories.push({ base: context.base, directory: expanded });
        }
      }
      if (call.name === "add_library" || call.name === "add_executable" || call.name === "target_sources") {
        const target = call.args[0];
        if (!target || target.startsWith("$")) continue;
        const sources = targetSources.get(target) ?? new Set<string>();
        for (const source of call.args.slice(1).flatMap((arg) => arg.split(";"))) {
          if (isCMakeOption(source)) continue;
          const expanded = expandCMakePath(source, context.base, context.projectRoot);
          if (expanded && candidates.some((candidate) => candidate.path === expanded)) sources.add(expanded);
        }
        targetSources.set(target, sources);
      }
      if (call.name === "target_include_directories") {
        const target = call.args[0];
        if (!target || target.startsWith("$")) continue;
        const directories: string[] = [];
        for (const argument of call.args.slice(1).flatMap((arg) => arg.split(";"))) {
          if (isCMakeOption(argument)) continue;
          const expanded = expandCMakePath(argument, context.base, context.projectRoot);
          if (expanded) directories.push(expanded);
        }
        const existing = targetIncludeDirectories.get(target) ?? [];
        existing.push(...directories);
        targetIncludeDirectories.set(target, existing);
      }
    }
  }

  for (const [target, sources] of targetSources) {
    const directories = targetIncludeDirectories.get(target) ?? [];
    for (const source of sources) {
      const current = targetIncludeDirectories.get(source) ?? [];
      current.push(...directories);
      targetIncludeDirectories.set(source, current);
    }
  }

  return {
    cmakeDirectories: uniqueDirectories(cmakeDirectories),
    compileCommands: parseCompileCommands(
      root,
      readTextWithinRoot(root, "compile_commands.json"),
    ),
    targetIncludeDirectories: new Map(
      [...targetIncludeDirectories]
        .filter(([key]) => !targetSources.has(key))
        .map(([key, directories]) => [key, [...new Set(directories)]]),
    ),
    packages,
  };
}

function isCMakeOption(value: string): boolean {
  return [
    "SYSTEM", "BEFORE", "AFTER", "PUBLIC", "PRIVATE", "INTERFACE",
    "STATIC", "SHARED", "MODULE", "OBJECT", "IMPORTED", "ALIAS",
    "EXCLUDE_FROM_ALL", "WIN32", "MACOSX_BUNDLE",
  ].includes(value.toUpperCase());
}

function readCMakeFiles(root: string, candidates: readonly CandidateFile[]): Record<string, string> {
  const files = new Set<string>(["CMakeLists.txt"]);
  for (const candidate of candidates) {
    let directory = path.posix.dirname(candidate.path);
    while (directory !== ".") {
      files.add(`${directory}/CMakeLists.txt`);
      directory = path.posix.dirname(directory);
    }
  }

  const result: Record<string, string> = {};
  for (const file of files) {
    const contents = readTextWithinRoot(root, file);
    if (contents !== null) result[file] = contents;
  }
  return result;
}

function readTextWithinRoot(root: string, relativeFile: string): string | null {
  const rootPath = path.resolve(root);
  const file = path.resolve(rootPath, ...relativeFile.split("/"));
  const relative = path.relative(rootPath, file);
  if (
    path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`)
  ) throw new Error(`Configuration file "${relativeFile}" escapes the analysis root.`);

  try {
    let directory = path.dirname(file);
    while (true) {
      const directoryInfo = lstatSync(directory, { throwIfNoEntry: false });
      if (!directoryInfo) return null;
      if (!directoryInfo.isDirectory()) {
        throw new Error(`Path component "${path.relative(rootPath, directory)}" is not a real directory.`);
      }
      if (directory === rootPath) break;
      const parent = path.dirname(directory);
      if (parent === directory || !isWithinRoot(rootPath, parent)) {
        throw new Error(`Path component "${path.relative(rootPath, directory)}" escapes the analysis root.`);
      }
      directory = parent;
    }

    const fileInfo = lstatSync(file, { throwIfNoEntry: false });
    if (!fileInfo) return null;
    if (!fileInfo.isFile()) {
      throw new Error(`"${relativeFile}" is not a regular file.`);
    }
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`Failed to read configuration file "${relativeFile}": ${errorMessage(error)}`, { cause: error });
  }
}

function parseCompileCommands(root: string, text: string | null): CompileCommand[] {
  if (text === null) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in configuration file "compile_commands.json": ${errorMessage(error)}`, { cause: error });
  }
  if (!Array.isArray(entries)) {
    throw new Error('Invalid configuration file "compile_commands.json": expected an array of compile commands.');
  }

  const commands: CompileCommand[] = [];
  for (const [index, value] of entries.entries()) {
    if (!isRecord(value) || typeof value.directory !== "string" || typeof value.file !== "string") {
      throw new Error(`Invalid configuration file "compile_commands.json": entry ${index} needs string directory and file fields.`);
    }
    const workingDirectory = path.resolve(root, value.directory);
    const file = toRepoPath(root, path.resolve(workingDirectory, value.file));
    if (!file) continue;
    const args = isStringArray(value.arguments)
      ? value.arguments
      : typeof value.command === "string" ? splitCommand(value.command) : null;
    if (!args) {
      throw new Error(`Invalid configuration file "compile_commands.json": entry ${index} needs string arguments or command.`);
    }
    commands.push({
      file,
      includeDirectories: includeArguments(args)
        .map((directory) => toRepoPath(root, path.resolve(workingDirectory, directory)))
        .filter((directory): directory is string => directory !== null),
    });
  }
  return commands;
}

function includeArguments(args: readonly string[]): string[] {
  const includes: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg) continue;
    if (["-I", "-isystem", "-iquote", "-idirafter", "/I"].includes(arg)) {
      const next = args[index + 1];
      if (next) includes.push(next);
      index++;
    } else if (arg.startsWith("-I") && arg.length > 2) {
      includes.push(arg.slice(2));
    } else if (arg.startsWith("/I") && arg.length > 2) {
      includes.push(arg.slice(2));
    } else if (["-isystem", "-iquote", "-idirafter"].some((prefix) => arg.startsWith(prefix) && arg.length > prefix.length)) {
      const prefix = ["-isystem", "-iquote", "-idirafter"].find((item) => arg.startsWith(item) && arg.length > item.length);
      if (prefix) includes.push(arg.slice(prefix.length));
    }
  }
  return includes;
}

function splitCommand(command: string): string[] {
  return command.match(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\s]+/g)?.map((part) =>
    part.startsWith('"') || part.startsWith("'") ? part.slice(1, -1) : part,
  ) ?? [];
}

function cmakeCalls(source: string): { name: string; args: string[] }[] {
  const withoutComments = source.replace(/#[^\r\n]*/g, " ");
  const calls: { name: string; args: string[] }[] = [];
  const pattern = /\b(project|include_directories|target_include_directories|add_library|add_executable|target_sources)\s*\(([^)]*)\)/gi;
  for (const match of withoutComments.matchAll(pattern)) {
    const name = match[1]?.toLowerCase();
    const body = match[2] ?? "";
    if (name) calls.push({ name, args: cmakeArguments(body) });
  }
  return calls;
}

function cmakeArguments(body: string): string[] {
  return body.match(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\s]+/g)?.map((argument) =>
    argument.startsWith('"') || argument.startsWith("'") ? argument.slice(1, -1) : argument,
  ) ?? [];
}

function expandCMakePath(value: string, base: string, projectRoot: string): string | null {
  if (value.includes("$<")) return null;
  const rootedInCMakeDirectory = value.includes("${CMAKE_CURRENT_SOURCE_DIR}");
  const rootedInProject = value.includes("${PROJECT_SOURCE_DIR}");
  const rootedInSource = value.includes("${CMAKE_SOURCE_DIR}");
  const expanded = value
    .replaceAll("${CMAKE_CURRENT_SOURCE_DIR}", base)
    .replaceAll("${PROJECT_SOURCE_DIR}", projectRoot)
    .replaceAll("${CMAKE_SOURCE_DIR}", ".");
  if (expanded.includes("${")) return null;
  const pathValue = rootedInCMakeDirectory || rootedInProject || rootedInSource
    ? path.posix.normalize(expanded)
    : path.posix.normalize(path.posix.join(base, expanded));
  return normalizeRepoPath(pathValue);
}

function uniqueDirectories(directories: readonly IncludeDirectory[]): IncludeDirectory[] {
  const seen = new Set<string>();
  return directories.filter((entry) => {
    const key = `${entry.base}\0${entry.directory}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeRepoPath(value: string): string | null {
  const normalized = path.posix.normalize(toPosix(value));
  if (normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) return null;
  return normalized === "." ? "." : normalized.replace(/^\.\//, "");
}

function toRepoPath(root: string, absolute: string): string | null {
  const relative = path.relative(root, absolute);
  if (!relative || relative === ".") return ".";
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) return null;
  return toPosix(relative);
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

function isWithin(file: string, directory: string): boolean {
  return directory === "." || file === directory || file.startsWith(`${directory}/`);
}

function isWithinRoot(root: string, pathToCheck: string): boolean {
  const relative = path.relative(root, pathToCheck);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function isSafeRepositoryPath(file: string): boolean {
  return file.length > 0 &&
    !file.includes("\\") &&
    !path.posix.isAbsolute(file) &&
    path.posix.normalize(file) === file &&
    file !== "." &&
    !file.startsWith("../");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
