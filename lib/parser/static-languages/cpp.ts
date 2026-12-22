import { lstatSync, readFileSync, type Stats } from "node:fs";
import path from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import type { CandidateFile } from "../walk.ts";
import { dedupeEdges } from "../graph.ts";
import type {
  Edge,
  ExternalKind,
  PackageRecord,
  Relationship,
  SkippedFile,
  StatusCounts,
  UnifiedSymbol,
  UnifiedUnresolvedReference,
} from "../types.ts";
import { createTreeSitterParser } from "./tree-sitter.ts";
import type { StaticLanguageResult } from "./types.ts";

const CPP_EXTENSIONS = new Set([".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"]);
const HEADER_EXTENSIONS = new Set([".h", ".hh", ".hpp", ".hxx"]);
const STANDARD_HEADERS = new Set([
  "algorithm", "any", "array", "atomic", "bit", "bitset", "cassert", "cctype",
  "cerrno", "cfenv", "cfloat", "charconv", "chrono", "cinttypes", "climits",
  "clocale", "cmath", "codecvt", "compare", "complex", "concepts", "condition_variable",
  "csetjmp", "csignal", "cstdarg", "cstddef", "cstdint", "cstdio", "cstdlib",
  "cstring", "ctgmath", "ctime", "cuchar", "cwchar", "cwctype", "deque", "exception",
  "execution", "expected", "filesystem", "format", "forward_list", "fstream",
  "functional", "future", "initializer_list", "iomanip", "ios", "iosfwd", "iostream",
  "istream", "iterator", "latch", "limits", "list", "locale", "map", "memory",
  "memory_resource", "mutex", "new", "numbers", "numeric", "optional", "ostream",
  "queue", "random", "ranges", "ratio", "regex", "scoped_allocator", "semaphore",
  "set", "shared_mutex", "span", "sstream", "stack", "stdexcept", "streambuf",
  "string", "string_view", "syncstream", "system_error", "thread", "tuple",
  "typeindex", "typeinfo", "type_traits", "unordered_map", "unordered_set", "utility",
  "valarray", "variant", "vector", "assert.h", "ctype.h", "errno.h", "float.h", "limits.h",
  "math.h", "stddef.h", "stdint.h", "stdio.h", "stdlib.h", "string.h", "time.h",
  "wchar.h", "wctype.h",
]);

type IncludeReference = {
  specifier: string;
  quoted: boolean;
  line: number;
};

type CppMetadata = {
  includeDirectories: string[];
  projects: { path: string; name: string | null }[];
};

type SymbolScope = { name: string; kind: "namespace" | "class" };

type SymbolResult = {
  symbols: UnifiedSymbol[];
  relationships: Relationship[];
};

type IncludeResolution =
  | { status: "internal"; target: string }
  | { status: "external"; external: ExternalKind }
  | {
      status: "unresolved";
      statusDetail: "possible" | "ambiguous" | "unresolved";
      reason: string;
      coverageReason: "file-not-found" | "ambiguous-module";
    };

export async function parseCpp(
  root: string,
  candidates: readonly CandidateFile[],
): Promise<StaticLanguageResult> {
  const absoluteRoot = path.resolve(root);
  const cppFiles = candidates.filter((candidate) => CPP_EXTENSIONS.has(path.extname(candidate.path).toLowerCase()));
  const metadata = readMetadata(absoluteRoot, cppFiles);
  const candidatePaths = new Set<string>();
  for (const candidate of candidates) {
    const repositoryPath = toRepositoryPath(candidate.path);
    if (repositoryPath && HEADER_EXTENSIONS.has(path.extname(repositoryPath).toLowerCase())) {
      candidatePaths.add(repositoryPath);
    }
  }
  for (const candidate of cppFiles) {
    const repositoryPath = toRepositoryPath(candidate.path);
    if (repositoryPath) {
      candidatePaths.add(repositoryPath);
    }
  }

  const parser = await createTreeSitterParser("cpp");
  const trees: { candidate: CandidateFile; tree: NonNullable<ReturnType<Parser["parse"]>> }[] = [];
  const skipped: SkippedFile[] = [];
  const symbols: UnifiedSymbol[] = [];
  const relationships: Relationship[] = [];
  const globalMainFiles = new Set<string>();
  const references: { from: string; include: IncludeReference }[] = [];
  try {
    for (const candidate of cppFiles) {
      const tree = parser.parse(candidate.content);
      if (!tree) {
        skipped.push({
          path: toRepositoryPath(candidate.path) ?? candidate.path,
          reason: "syntax-error",
          detail: "Tree-sitter did not return a syntax tree.",
        });
        continue;
      }
      if (tree.rootNode.hasError) {
        const errorNode = findErrorNode(tree.rootNode);
        skipped.push({
          path: toRepositoryPath(candidate.path) ?? candidate.path,
          reason: "syntax-error",
          detail: errorNode ? `Tree-sitter reported a syntax error at line ${errorNode.startPosition.row + 1}.` : "Tree-sitter reported a syntax error.",
        });
        tree.delete();
        continue;
      }

      const filePath = toRepositoryPath(candidate.path);
      if (!filePath) {
        skipped.push({ path: candidate.path, reason: "unreadable", detail: "The path is outside the repository root." });
        tree.delete();
        continue;
      }

      trees.push({ candidate, tree });
      const extracted = extractSymbols(tree.rootNode, filePath);
      symbols.push(...extracted.symbols);
      relationships.push(...extracted.relationships);
      if (tree.rootNode.namedChildren.some((node) =>
        node.type === "function_definition" &&
        isFunctionNamed(node, "main"),
      )) {
        globalMainFiles.add(filePath);
      }
      references.push(...extractIncludes(tree.rootNode).map((include) => ({ from: filePath, include })));
    }

    const edges: Edge[] = [];
    const unresolvedReferences: UnifiedUnresolvedReference[] = [];
    const counts: StatusCounts = { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 };
    const externalCounts: Record<ExternalKind, number> = { package: 0, builtin: 0, "outside-root": 0 };
    const unresolvedByReason: StaticLanguageResult["coverage"]["unresolvedByReason"] = {};
    const externalReferences: StaticLanguageResult["externalReferences"] = [];
    for (const { from, include } of references) {
      counts.seen++;
      const outcome = resolveInclude(
        absoluteRoot,
        from,
        include,
        metadata.includeDirectories,
        candidatePaths,
      );
      if (outcome.status === "internal") {
        counts.internal++;
        edges.push({
          source: from,
          target: outcome.target,
          kind: "import",
          typeOnly: false,
          specifier: include.specifier,
          line: include.line,
        });
        relationships.push({
          from,
          to: outcome.target,
          fromKind: "file",
          toKind: "file",
          kind: "import",
          status: "resolved",
          language: "cpp",
          location: { file: from, line: include.line, endLine: include.line },
          evidence: include.specifier,
          filePath: from,
          metadata: {},
        });
      } else if (outcome.status === "external") {
        counts.external++;
        externalCounts[outcome.external]++;
        externalReferences.push({
          from,
          specifier: include.specifier,
          line: include.line,
          kind: outcome.external,
        });
        relationships.push({
          from,
          to: null,
          fromKind: "file",
          toKind: "file",
          kind: "import",
          status: "external",
          language: "cpp",
          location: { file: from, line: include.line, endLine: include.line },
          evidence: include.specifier,
          filePath: from,
          metadata: {},
        });
      } else {
        counts.unresolved++;
        const coverageReason = outcome.coverageReason === "ambiguous-module"
          ? "ambiguous-language-reference"
          : "unresolved-include";
        unresolvedByReason[coverageReason] = (unresolvedByReason[coverageReason] ?? 0) + 1;
        unresolvedReferences.push({
          from,
          specifier: include.specifier,
          status: outcome.statusDetail,
          reason: outcome.reason,
          location: { file: from, line: include.line, endLine: include.line },
        });
        relationships.push({
          from,
          to: null,
          fromKind: "file",
          toKind: "file",
          kind: "import",
          status: outcome.statusDetail,
          language: "cpp",
          location: { file: from, line: include.line, endLine: include.line },
          evidence: include.specifier,
          filePath: from,
          metadata: {},
        });
      }
    }

    const packages: PackageRecord[] = metadata.projects.map((project) => {
      const prefix = project.path === "." ? "" : `${project.path}/`;
      const entryPoints = [...globalMainFiles].filter((file) => prefix === "" || file.startsWith(prefix));
      return {
        path: project.path,
        language: "cpp",
        name: project.name,
        frameworks: [],
        entryPoints: [...new Set(entryPoints)].sort((a, b) => a.localeCompare(b)),
      };
    });

    return {
      language: "cpp",
      files: trees.map(({ candidate }) => toRepositoryPath(candidate.path)).filter((file): file is string => file !== null),
      skipped: skipped.sort((a, b) => a.path.localeCompare(b.path)),
      edges: dedupeEdges(edges),
      symbols,
      relationships,
      unresolvedReferences,
      externalReferences,
      packages,
      coverage: {
        imports: counts,
        external: externalCounts,
        unresolvedByReason,
      },
    };
  } finally {
    for (const { tree } of trees) tree.delete();
    parser.delete();
  }
}

function extractIncludes(rootNode: Node): IncludeReference[] {
  const includes: IncludeReference[] = [];
  visit(rootNode, (node) => {
    if (node.type !== "preproc_include") return;
    const literal = node.namedChildren.find((child) =>
      child.type === "string_literal" || child.type === "system_lib_string",
    );
    if (!literal) {
      includes.push({
        specifier: node.namedChildren.map((child) => child.text).join(" ").trim() || node.text.trim(),
        quoted: false,
        line: node.startPosition.row + 1,
      });
      return;
    }
    const quoted = literal.type === "string_literal";
    const specifier = quoted
      ? literal.namedChildren.find((child) => child.type === "string_content")?.text ?? ""
      : literal.text.slice(1, -1);
    includes.push({ specifier, quoted, line: node.startPosition.row + 1 });
  });
  return includes;
}

function extractSymbols(rootNode: Node, file: string): SymbolResult {
  const result: SymbolResult = { symbols: [], relationships: [] };
  walkSymbols(rootNode, file, [], result, null);
  return result;
}

function walkSymbols(
  node: Node,
  file: string,
  scopes: readonly SymbolScope[],
  result: SymbolResult,
  template: string | null,
): void {
  if (node.type === "template_declaration") {
    const declaration = node.namedChildren.find((child) => child.type !== "template_parameter_list");
    if (declaration) {
      const templateText = node.text.slice(0, declaration.startIndex - node.startIndex).trim();
      walkSymbols(declaration, file, scopes, result, templateText || "template<>");
    }
    return;
  }

  if (node.type === "namespace_definition") {
    const body = node.namedChildren.find((child) => child.type === "declaration_list");
    const nameNodes = node.namedChildren.filter((child) =>
      child.type === "namespace_identifier" || child.type === "nested_namespace_specifier",
    );
    const names = nameNodes.flatMap((child) => child.text.split("::").map((part) => part.trim()).filter(Boolean));
    const nextScopes = names.length > 0
      ? [...scopes, ...names.map((name): SymbolScope => ({ name, kind: "namespace" }))]
      : scopes;
    if (names.length > 0) {
      let nestedScopes = [...scopes];
      for (const name of names) {
        nestedScopes = [...nestedScopes, { name, kind: "namespace" }];
        result.symbols.push(makeSymbol(name, nestedScopes, "package", file, node, template));
      }
    }
    if (body) walkSymbols(body, file, nextScopes, result, template);
    return;
  }

  if (node.type === "class_specifier" || node.type === "struct_specifier" || node.type === "union_specifier") {
    const nameNode = node.namedChildren.find((child) => child.type === "type_identifier");
    const name = nameNode?.text;
    const body = node.namedChildren.find((child) => child.type === "field_declaration_list");
    let nextScopes = scopes;
    if (name) {
      nextScopes = [...scopes, { name, kind: "class" }];
      result.symbols.push(makeSymbol(name, nextScopes, "class", file, node, template));
      const baseClause = node.namedChildren.find((child) => child.type === "base_class_clause");
      if (baseClause) {
        for (const base of baseClause.namedChildren.filter((child) =>
          child.type !== "access_specifier" && !["virtual", "public", "private", "protected"].includes(child.text),
        )) {
          result.relationships.push({
            from: qualifiedName(nextScopes),
            to: null,
            fromKind: "symbol",
            toKind: "symbol",
            kind: "inheritance",
            status: "possible",
            language: "cpp",
            location: location(file, base),
            evidence: base.text,
            filePath: file,
            metadata: {},
          });
        }
      }
    }
    if (body) walkSymbols(body, file, nextScopes, result, template);
    return;
  }

  if (node.type === "function_definition") {
    const declarator = findDescendant(node, (child) => child.type === "function_declarator");
    const name = declarator ? declaratorName(declarator) : null;
    if (name) {
      result.symbols.push(makeSymbol(
        name,
        scopes,
        scopes.some((scope) => scope.kind === "class") ? "method" : "function",
        file,
        node,
        template,
      ));
    }
    return;
  }

  if (node.type === "declaration" || node.type === "field_declaration") {
    const declarator = findDescendant(node, (child) => child.type === "function_declarator");
    const name = declarator ? declaratorName(declarator) : null;
    if (name && (node.type === "declaration" || scopes.some((scope) => scope.kind === "class"))) {
      result.symbols.push(makeSymbol(
        name,
        scopes,
        scopes.some((scope) => scope.kind === "class") ? "method" : "function",
        file,
        node,
        template,
      ));
    }
  }

  for (const child of node.namedChildren) walkSymbols(child, file, scopes, result, template);
}

function makeSymbol(
  name: string,
  scopes: readonly SymbolScope[],
  kind: UnifiedSymbol["kind"],
  file: string,
  node: Node,
  template: string | null,
): UnifiedSymbol {
  return {
    name,
    qualifiedName: qualifiedName(
      kind === "package" || kind === "class"
        ? scopes
        : [...scopes, { name, kind: "class" }],
    ),
    kind,
    language: "cpp",
    location: location(file, node),
    exported: false,
    evidence: template ? [template] : [],
    filePath: file,
    signature: undefined,
    docComment: undefined,
    metadata: {},
  };
}

function qualifiedName(scopes: readonly SymbolScope[]): string {
  return scopes.map((scope) => scope.name).join("::");
}

function declaratorName(node: Node): string | null {
  const declarator = node.childForFieldName("declarator");
  if (!declarator) return null;
  let name: string | null = null;
  visit(declarator, (child) => {
    if (child.type === "identifier" || child.type === "field_identifier" || child.type === "operator_name") {
      name = child.text;
    }
  });
  return name;
}

function isFunctionNamed(node: Node, name: string): boolean {
  const declarator = findDescendant(node, (child) => child.type === "function_declarator");
  return declarator !== null && declaratorName(declarator) === name;
}

function findDescendant(node: Node, predicate: (candidate: Node) => boolean): Node | null {
  if (predicate(node)) return node;
  for (const child of node.namedChildren) {
    const found = findDescendant(child, predicate);
    if (found) return found;
  }
  return null;
}

function findErrorNode(node: Node): Node | null {
  if (node.type === "ERROR" || node.isMissing) return node;
  for (const child of node.children) {
    const error = findErrorNode(child);
    if (error) return error;
  }
  return null;
}

function visit(node: Node, callback: (node: Node) => void): void {
  callback(node);
  for (const child of node.namedChildren) visit(child, callback);
}

function location(file: string, node: Node) {
  return {
    file,
    line: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

function resolveInclude(
  root: string,
  from: string,
  include: IncludeReference,
  includeDirectories: readonly string[],
  candidatePaths: ReadonlySet<string>,
): IncludeResolution {
  if (!include.specifier) {
    return {
      status: "unresolved",
      statusDetail: "possible",
      reason: "The preprocessor include is not a literal header name.",
      coverageReason: "file-not-found",
    };
  }

  const localDirectory = path.dirname(path.resolve(root, from));
  const searchDirectories = include.quoted
    ? [localDirectory, ...includeDirectories]
    : [...includeDirectories];
  const matches = new Set<string>();
  for (const directory of [...new Set(searchDirectories)]) {
    const absolute = path.resolve(directory, include.specifier);
    const relative = toRepositoryPath(path.relative(root, absolute));
    if (relative && candidatePaths.has(relative)) matches.add(relative);
    if (include.quoted && relative && matches.has(relative) && directory === localDirectory) {
      return { status: "internal", target: relative };
    }
  }

  if (matches.size === 1) return { status: "internal", target: [...matches][0] };
  if (matches.size > 1) {
    return {
      status: "unresolved",
      statusDetail: "ambiguous",
      reason: "More than one analyzed header matches the include through the known search paths.",
      coverageReason: "ambiguous-module",
    };
  }

  if (!include.quoted && STANDARD_HEADERS.has(path.posix.basename(include.specifier))) {
    return { status: "external", external: "builtin" };
  }
  return {
    status: "unresolved",
    statusDetail: "possible",
    reason: "No analyzed header matches this include in the repository or statically discovered include directories.",
    coverageReason: "file-not-found",
  };
}

function readMetadata(
  root: string,
  candidates: readonly CandidateFile[],
): CppMetadata {
  const includeDirectories = new Set<string>();
  const projects = new Map<string, string | null>();
  const readMetadataFile = (repositoryPath: string): string | null => {
    const normalized = toRepositoryPath(repositoryPath);
    if (normalized === null) return null;
    let absolute = root;
    const components = normalized.split("/");
    for (let index = 0; index < components.length; index++) {
      const component = components[index];
      if (!component) continue;
      absolute = path.join(absolute, component);
      let stat: Stats | undefined;
      try {
        stat = lstatSync(absolute, { throwIfNoEntry: false });
      } catch (error) {
        throw metadataReadError(repositoryPath, error);
      }
      if (!stat) return null;
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to read C++ configuration through a symbolic link: ${repositoryPath}`);
      }
      const isLast = index === components.length - 1;
      if (isLast ? !stat.isFile() : !stat.isDirectory()) return null;
    }
    try {
      return readFileSync(absolute, "utf8");
    } catch (error) {
      throw metadataReadError(repositoryPath, error);
    }
  };

  const commandsText = readMetadataFile("compile_commands.json");
  if (commandsText !== null) {
    let parsedCommands: unknown;
    try {
      parsedCommands = JSON.parse(commandsText);
    } catch (error) {
      throw metadataReadError("compile_commands.json", error);
    }
    if (!Array.isArray(parsedCommands)) {
      throw new Error('Invalid C++ configuration "compile_commands.json": expected an array.');
    }
    for (const [index, command] of parsedCommands.entries()) {
      if (!isRecord(command) || typeof command.directory !== "string") {
        throw new Error(`Invalid C++ configuration "compile_commands.json": entry ${index} has no directory.`);
      }
      const args = command.arguments === undefined
        ? typeof command.command === "string" ? splitCommand(command.command) : null
        : stringArray(command.arguments);
      if (!args) {
        throw new Error(`Invalid C++ configuration "compile_commands.json": entry ${index} has no valid arguments.`);
      }
      const directory = path.resolve(root, command.directory);
      for (const includeDirectory of extractCommandIncludes(args)) {
        addIncludeDirectory(includeDirectories, root, path.resolve(directory, includeDirectory));
      }
    }
  }

  const cmakePaths = new Set<string>(["CMakeLists.txt"]);
  for (const candidate of candidates) {
    const candidatePath = toRepositoryPath(candidate.path);
    if (!candidatePath) continue;
    let directory = path.posix.dirname(candidatePath);
    while (directory !== ".") {
      cmakePaths.add(`${directory}/CMakeLists.txt`);
      directory = path.posix.dirname(directory);
    }
  }
  for (const cmakePath of cmakePaths) {
    const source = readMetadataFile(cmakePath);
    if (source === null) continue;
    const directory = path.resolve(root, path.posix.dirname(cmakePath));
    const projectName = readCmakeProjectName(source);
    if (projectName !== null) projects.set(path.posix.dirname(cmakePath), projectName);
    for (const include of extractCmakeIncludes(source, directory, root)) {
      addIncludeDirectory(includeDirectories, root, path.resolve(directory, include));
    }
  }
  return {
    includeDirectories: [...includeDirectories],
    projects: [...projects].map(([projectPath, name]) => ({ path: projectPath, name })),
  };
}

function extractCommandIncludes(args: readonly string[]): string[] {
  const directories: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === "-I" || argument === "-isystem" || argument === "-iquote" || argument === "-idirafter" || argument === "/I") {
      const next = args[index + 1];
      if (next) directories.push(next);
      index++;
    } else if (argument.startsWith("-I") || argument.startsWith("-isystem") || argument.startsWith("-iquote") ||
      argument.startsWith("-idirafter") || argument.startsWith("/I")) {
      const prefix = argument.startsWith("-isystem") ? "-isystem"
        : argument.startsWith("-iquote") ? "-iquote"
          : argument.startsWith("-idirafter") ? "-idirafter"
            : argument.startsWith("/I") ? "/I" : "-I";
      const value = argument.slice(prefix.length);
      if (value) directories.push(value);
    }
  }
  return directories;
}

function extractCmakeIncludes(source: string, cmakeDirectory: string, root: string): string[] {
  const uncommented = source.replace(/#[^\r\n]*/g, " ");
  const variables = new Map<string, string>();
  const setPattern = /\bset\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s+([^)]*)\)/gi;
  for (const match of uncommented.matchAll(setPattern)) {
    variables.set(match[1], match[2].trim().replace(/^["']|["']$/g, ""));
  }
  const directories: string[] = [];
  // shortcut: target-scoped paths are ignored, add source-to-target mapping to resolve them.
  const includePattern = /\binclude_directories\s*\(([^)]*)\)/gi;
  for (const match of uncommented.matchAll(includePattern)) {
    const tokens = match[1].match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
    const values = tokens
      .map((token) => token.replace(/^["']|["']$/g, ""))
      .filter((token) => !/^(?:PUBLIC|PRIVATE|INTERFACE|SYSTEM|BEFORE|AFTER)$/i.test(token));
    for (const value of values) {
      let expanded = value;
      for (let pass = 0; pass < 3; pass++) {
        expanded = expanded.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_whole, variable: string) => {
          if (variable === "CMAKE_CURRENT_SOURCE_DIR" || variable === "CMAKE_CURRENT_LIST_DIR") return ".";
          if (variable === "PROJECT_SOURCE_DIR" || variable === "CMAKE_SOURCE_DIR") {
            return path.relative(cmakeDirectory, root) || ".";
          }
          return variables.get(variable) ?? "";
        });
      }
      for (const part of expanded.split(";")) {
        if (part && !part.includes("$")) directories.push(part);
      }
    }
  }
  return directories;
}

function readCmakeProjectName(source: string): string | null {
  const uncommented = source.replace(/#[^\r\n]*/g, " ");
  const match = /\bproject\s*\(\s*("[^"]*"|'[^']*'|[^\s)]+)/i.exec(uncommented);
  return match?.[1].replace(/^["']|["']$/g, "") ?? null;
}

function metadataReadError(repositoryPath: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(`Failed to read C++ configuration "${repositoryPath}": ${detail}`);
}

function splitCommand(command: string): string[] {
  return command.match(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\s]+/g)
    ?.map((part) => part.replace(/^["']|["']$/g, "")) ?? [];
}

function addIncludeDirectory(target: Set<string>, root: string, absolute: string): void {
  const relative = path.relative(root, absolute);
  if (relative === "") {
    target.add(root);
    return;
  }
  const repositoryPath = toRepositoryPath(relative);
  if (repositoryPath !== null) target.add(path.resolve(root, repositoryPath));
}

function toRepositoryPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  if (path.isAbsolute(filePath)) return null;
  const result = path.posix.normalize(normalized);
  if (result === ".." || result.startsWith("../")) return null;
  return result === "." ? null : result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const strings: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    strings.push(item);
  }
  return strings;
}
