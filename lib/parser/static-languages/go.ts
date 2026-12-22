import { lstatSync, readFileSync, type Stats } from "node:fs";
import nativePath from "node:path";
import { posix as path } from "node:path";
import type { Node } from "web-tree-sitter";
import type { CandidateFile } from "../walk.ts";
import type { Edge, ExternalKind, PackageRecord, Relationship, SkippedFile, StatusCounts, UnifiedSymbol, UnifiedUnresolvedReference, UnresolvedReason } from "../types.ts";
import { createTreeSitterParser } from "./tree-sitter.ts";
import type { StaticLanguageResult } from "./types.ts";

export type GoSourceFile = {
  /** Repository-relative path. Both slash styles are accepted. */
  path: string;
  content: string;
};

type GoModule = {
  root: string;
  modulePath: string;
  dependencies: Set<string>;
  replacements: GoReplacement[];
};

type GoReplacement = {
  modulePath: string;
  root: string | null;
};

type ParsedGoFile = {
  path: string;
  directory: string;
  packageName: string;
  module: GoModule | null;
  imports: GoImport[];
  symbols: UnifiedSymbol[];
  concurrency: Relationship[];
  main: boolean;
};

type GoImport = {
  specifier: string;
  line: number;
};

type ImportResolution =
  | { status: "internal"; targets: string[]; packageDirectory: string | null }
  | { status: "external"; external: ExternalKind }
  | { status: "ambiguous"; reason: "ambiguous-module"; detail: string }
  | { status: "unresolved"; reason: UnresolvedReason; detail: string };

type ModuleMapping = {
  importPrefix: string;
  root: string;
};

const STANDARD_LIBRARY_ROOTS = new Set([
  "archive", "bufio", "bytes", "cmp", "compress", "container", "context", "crypto", "database", "debug",
  "embed", "encoding", "errors", "expvar", "flag", "fmt", "go", "hash", "html", "image", "index", "io",
  "iter", "log", "maps", "math", "mime", "net", "os", "path", "plugin", "reflect", "regexp", "runtime",
  "slices", "sort", "strconv", "strings", "structs", "sync", "syscall", "testing", "text", "time", "unicode",
  "unique", "unsafe", "weak",
]);

/**
 * Parses Go source and module/workspace metadata without invoking Go tooling.
 * Internal imports resolve only when a matching source package is present in
 * the current module, an active workspace module, or an explicit local replace.
 */
export async function parseGo(root: string, candidates: readonly CandidateFile[]): Promise<StaticLanguageResult> {
  const sourceFiles: GoSourceFile[] = candidates
    .filter((candidate) => candidate.path.endsWith(".go"))
    .map((candidate) => ({ path: candidate.path, content: candidate.content }));
  return parseGoSources([...sourceFiles, ...readGoConfiguration(root, candidates)]);
}

function readGoConfiguration(root: string, candidates: readonly CandidateFile[]): GoSourceFile[] {
  const repositoryRoot = nativePath.resolve(root);
  const directories = new Set<string>([""]);
  for (const candidate of candidates) {
    if (!candidate.path.endsWith(".go")) continue;
    let directory = path.dirname(normalizeRepositoryPath(candidate.path));
    while (directory !== "." && directory !== ".." && !directory.startsWith("../")) {
      directories.add(directory);
      directory = path.dirname(directory);
    }
  }
  const configs: GoSourceFile[] = [];
  for (const directory of directories) {
    for (const filename of ["go.mod", "go.work"]) {
      const relativePath = directory ? `${directory}/${filename}` : filename;
      const absolutePath = nativePath.resolve(repositoryRoot, relativePath);
      const fromRoot = nativePath.relative(repositoryRoot, absolutePath);
      if (fromRoot === ".." || fromRoot.startsWith(`..${nativePath.sep}`) || nativePath.isAbsolute(fromRoot)) continue;
      const content = readGoConfigurationFile(repositoryRoot, relativePath);
      if (content !== null) configs.push({ path: relativePath, content });
    }
  }
  return configs;
}

function readGoConfigurationFile(root: string, relativePath: string): string | null {
  let absolutePath = root;
  const components = relativePath.split("/");
  for (const [index, component] of components.entries()) {
    absolutePath = nativePath.join(absolutePath, component);
    let stat: Stats | undefined;
    try {
      stat = lstatSync(absolutePath, { throwIfNoEntry: false });
    } catch (error) {
      throw goConfigurationError(relativePath, error);
    }
    if (!stat) return null;
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlinked Go configuration "${relativePath}".`);
    }
    const final = index === components.length - 1;
    if (final ? !stat.isFile() : !stat.isDirectory()) return null;
  }
  try {
    return readFileSync(absolutePath, "utf8");
  } catch (error) {
    throw goConfigurationError(relativePath, error);
  }
}

function goConfigurationError(relativePath: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(`Failed to read Go configuration "${relativePath}": ${detail}`);
}

/** Pure-input entry point used by the adapter tests. */
export async function parseGoSources(files: readonly GoSourceFile[]): Promise<StaticLanguageResult> {
  const normalized = normalizeInputs(files);
  const modules = normalized
    .filter((file) => path.basename(file.path) === "go.mod")
    .map((file) => parseGoMod(file.path, file.content));
  const workspaceFiles = normalized.filter((file) => path.basename(file.path) === "go.work");
  const workspaces = workspaceFiles.map((file) => parseGoWork(file.path, file.content));
  const workspaceRoots = workspaces.flatMap((workspace) => workspace.roots);
  const workspaceReplacements = workspaces.flatMap((workspace) => workspace.replacements);
  const hasWorkspace = workspaceFiles.length > 0;
  const parsedFiles: ParsedGoFile[] = [];
  const skipped: SkippedFile[] = [];
  const parser = await createTreeSitterParser("go");

  try {
    for (const file of normalized) {
      if (!file.path.endsWith(".go")) continue;
      const tree = parser.parse(file.content);
      if (!tree) {
        skipped.push({
          path: file.path,
          reason: "syntax-error",
          detail: "Tree-sitter did not produce a syntax tree.",
        });
        continue;
      }

      try {
        const root = tree.rootNode;
        if (root.hasError) {
          skipped.push({
            path: file.path,
            reason: "syntax-error",
            detail: "Tree-sitter reported a syntax error; symbols and imports were omitted.",
          });
          continue;
        }

        const packageName = root.descendantsOfType("package_clause")[0]
          ?.namedChildren.find((node) => node.type === "package_identifier")?.text ?? "";
        const goModule = nearestModule(file.path, modules);
        const imports = root.descendantsOfType("import_spec").flatMap((node) => {
          const literal = node.childForFieldName("path");
          const specifier = literal ? unquoteGoString(literal.text) : null;
          return !literal || specifier === null ? [] : [{ specifier, line: literal.startPosition.row + 1 }];
        });
        const symbols = extractSymbols(file.path, packageName, root);
        const concurrency = extractConcurrency(file.path, root);
        const main = root.descendantsOfType("function_declaration").some((node) =>
          node.childForFieldName("name")?.text === "main",
        );

        parsedFiles.push({
          path: file.path,
          directory: path.dirname(file.path) === "." ? "" : path.dirname(file.path),
          packageName,
          module: goModule,
          imports,
          symbols,
          concurrency,
          main,
        });
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }

  const packageGroups = groupPackages(parsedFiles);
  const packages: PackageRecord[] = [...packageGroups.values()]
    .map((group) => ({
      path: group.path || ".",
      language: "go" as const,
      name: group.name,
      frameworks: [],
      entryPoints: group.entryPoints,
    }))
    .sort((a, b) => a.path.localeCompare(b.path) || (a.name ?? "").localeCompare(b.name ?? ""));
  const activeRoots = getActiveModuleRoots(modules, workspaceRoots, hasWorkspace);
  const mappings = getModuleMappings(modules, activeRoots, workspaceReplacements);
  const knownLocalModules = new Set(modules.map((goModule) => goModule.root));
  const edges: Edge[] = [];
  const unresolvedReferences: UnifiedUnresolvedReference[] = [];
  const externalReferences: StaticLanguageResult["externalReferences"] = [];
  const relationships = parsedFiles.flatMap((file) => file.concurrency);
  const importsCoverage: StatusCounts = { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 };
  const external: Record<ExternalKind, number> = { package: 0, builtin: 0, "outside-root": 0 };
  const unresolvedByReason: Partial<Record<UnresolvedReason, number>> = {};
  const edgeKeys = new Set<string>();

  for (const file of parsedFiles) {
    for (const imported of file.imports) {
      importsCoverage.seen += 1;
      const resolution = resolveImport(
        file,
        imported.specifier,
        packageGroups,
        mappings,
        modules,
        knownLocalModules,
        workspaceReplacements,
      );
      if (resolution.status === "internal") {
        importsCoverage.internal += 1;
        if (resolution.packageDirectory !== null) {
          relationships.push({
            from: file.path,
            to: resolution.packageDirectory,
            fromKind: "file",
            toKind: "file",
            kind: "import",
            status: "resolved",
            language: "go",
            location: { file: file.path, line: imported.line, endLine: null },
            evidence: imported.specifier,
            filePath: file.path,
            metadata: {},
          });
          continue;
        }
        for (const target of resolution.targets) {
          const key = `${file.path}\0${target}`;
          if (edgeKeys.has(key)) continue;
          edgeKeys.add(key);
          edges.push({
            source: file.path,
            target,
            kind: "import",
            typeOnly: false,
            specifier: imported.specifier,
            line: imported.line,
          });
        }
      } else if (resolution.status === "external") {
        importsCoverage.external += 1;
        external[resolution.external] += 1;
        externalReferences.push({
          from: file.path,
          specifier: imported.specifier,
          line: imported.line,
          kind: resolution.external,
        });
      } else {
        importsCoverage.unresolved += 1;
        const coverageReason = resolution.status === "ambiguous"
          ? "ambiguous-language-reference"
          : "language-module-not-found";
        unresolvedByReason[coverageReason] = (unresolvedByReason[coverageReason] ?? 0) + 1;
        unresolvedReferences.push({
          from: file.path,
          specifier: imported.specifier,
          status: resolution.status,
          reason: resolution.detail,
          location: { file: file.path, line: imported.line, endLine: null },
        });
      }
    }
  }

  return {
    language: "go",
    files: parsedFiles.map((file) => file.path).sort(),
    skipped: skipped.sort((a, b) => a.path.localeCompare(b.path)),
    edges: edges.sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target)),
    symbols: parsedFiles.flatMap((file) => file.symbols).sort(compareSymbols),
    relationships: relationships.sort((a, b) =>
      a.location.file.localeCompare(b.location.file) || a.location.line - b.location.line || a.evidence.localeCompare(b.evidence),
    ),
    unresolvedReferences: unresolvedReferences.sort((a, b) =>
      a.from.localeCompare(b.from) || a.location.line - b.location.line || a.specifier.localeCompare(b.specifier),
    ),
    externalReferences: externalReferences.sort((a, b) =>
      a.from.localeCompare(b.from) || a.line - b.line || a.specifier.localeCompare(b.specifier),
    ),
    packages,
    coverage: { imports: importsCoverage, external, unresolvedByReason },
  };
}

function normalizeInputs(files: readonly GoSourceFile[]): GoSourceFile[] {
  return files.map((file) => ({
    path: normalizeRepositoryPath(file.path),
    content: file.content,
  })).sort((a, b) => a.path.localeCompare(b.path));
}

function normalizeRepositoryPath(value: string): string {
  const normalized = path.normalize(value.replace(/\\/g, "/")).replace(/^\.\/+/, "");
  return normalized === "." ? "" : normalized;
}

function parseGoMod(filePath: string, content: string): GoModule {
  const root = path.dirname(filePath);
  const dependencies = new Set<string>();
  const replacements: GoReplacement[] = [];
  let modulePath = "";
  let block: "require" | "replace" | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (line === ")") {
      block = null;
      continue;
    }
    const startBlock = /^(require|replace)\s*\($/.exec(line);
    if (startBlock) {
      block = startBlock[1] === "require" ? "require" : "replace";
      continue;
    }
    const moduleMatch = /^module\s+(.+)$/.exec(line);
    if (moduleMatch) {
      modulePath = unquoteGoString(moduleMatch[1].trim()) ?? moduleMatch[1].trim();
      continue;
    }
    if (block === "require" || /^require\s+/.test(line)) {
      const requirement = /^(?:require\s+)?([^\s]+)\s+[^\s]+/.exec(line);
      if (requirement) dependencies.add(requirement[1]);
      continue;
    }
    if (block === "replace" || /^replace\s+/.test(line)) {
      const replacement = parseReplace(line.replace(/^replace\s+/, ""));
      if (replacement) replacements.push(replacement);
    }
  }

  return { root: root === "." ? "" : root, modulePath, dependencies, replacements };
}

function parseGoWork(filePath: string, content: string): { roots: string[]; replacements: GoReplacement[] } {
  const directory = path.dirname(filePath);
  const roots: string[] = [];
  const replacements: GoReplacement[] = [];
  let block: "use" | "replace" | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (line === ")") {
      block = null;
      continue;
    }
    const startBlock = /^(use|replace)\s*\($/.exec(line);
    if (startBlock) {
      block = startBlock[1] === "use" ? "use" : "replace";
      continue;
    }
    if (block === "use" || /^use\s+/.test(line)) {
      const directoryPath = line.replace(/^use\s+/, "").trim().replace(/^"|"$/g, "");
      roots.push(resolveRepositoryPath(directory, directoryPath));
      continue;
    }
    if (block === "replace" || /^replace\s+/.test(line)) {
      const replacement = parseReplace(line.replace(/^replace\s+/, ""), directory);
      if (replacement) replacements.push(replacement);
    }
  }

  return { roots, replacements };
}

function parseReplace(expression: string, baseDirectory = ""): GoReplacement | null {
  const match = /^(\S+)(?:\s+\S+)?\s*=>\s*(\S+)/.exec(expression);
  if (!match) return null;
  const target = match[2].replace(/^"|"$/g, "");
  const local = target.startsWith(".") || target.startsWith("/");
  return {
    modulePath: match[1],
    root: local ? resolveRepositoryPath(baseDirectory, target) : null,
  };
}

function resolveRepositoryPath(base: string, relative: string): string {
  const resolved = path.normalize(path.join(base, relative.replace(/\\/g, "/")));
  return resolved === "." ? "" : resolved;
}

function nearestModule(filePath: string, modules: GoModule[]): GoModule | null {
  const directory = path.dirname(filePath);
  return modules
    .filter((goModule) => isWithin(directory, goModule.root))
    .sort((a, b) => b.root.length - a.root.length)[0] ?? null;
}

function getActiveModuleRoots(modules: GoModule[], workspaceRoots: string[], hasWorkspace: boolean): Set<string> {
  if (!hasWorkspace) return new Set();
  const active = new Set<string>();
  for (const root of workspaceRoots) {
    const workspaceModule = modules.find((item) => item.root === root);
    if (workspaceModule) active.add(workspaceModule.root);
  }
  return active;
}

function getModuleMappings(
  modules: GoModule[],
  activeRoots: Set<string>,
  workspaceReplacements: GoReplacement[],
): ModuleMapping[] {
  const mappings: ModuleMapping[] = [];
  for (const goModule of modules) {
    if (activeRoots.has(goModule.root) && goModule.modulePath) {
      mappings.push({ importPrefix: goModule.modulePath, root: goModule.root });
    }
  }
  for (const goModule of modules) {
    for (const replacement of goModule.replacements) {
      if (replacement.root !== null && !isOutsideRepositoryPath(replacement.root)) {
        mappings.push({ importPrefix: replacement.modulePath, root: replacement.root });
      }
    }
  }
  for (const replacement of workspaceReplacements) {
    if (replacement.root !== null && !isOutsideRepositoryPath(replacement.root)) {
      mappings.push({ importPrefix: replacement.modulePath, root: replacement.root });
    }
  }
  return mappings;
}

function groupPackages(files: ParsedGoFile[]): Map<string, { path: string; name: string; files: string[]; entryPoints: string[] }> {
  const groups = new Map<string, { path: string; name: string; files: string[]; entryPoints: string[] }>();
  for (const file of files) {
    if (!file.packageName) continue;
    const key = `${file.directory}\0${file.packageName}`;
    const group = groups.get(key) ?? { path: file.directory, name: file.packageName, files: [], entryPoints: [] };
    group.files.push(file.path);
    if (file.packageName === "main" && file.main) group.entryPoints.push(file.path);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.files.sort();
    group.entryPoints.sort();
  }
  return groups;
}

function resolveImport(
  file: ParsedGoFile,
  specifier: string,
  packageGroups: Map<string, { path: string; name: string; files: string[]; entryPoints: string[] }>,
  mappings: ModuleMapping[],
  modules: GoModule[],
  knownLocalModules: Set<string>,
  workspaceReplacements: GoReplacement[],
): ImportResolution {
  const allReplacements = [...file.module?.replacements ?? [], ...workspaceReplacements];
  if (allReplacements.some((replacement) =>
    replacement.root !== null
      && isOutsideRepositoryPath(replacement.root)
      && pathMatchesPrefix(specifier, replacement.modulePath),
  )) {
    return { status: "external", external: "outside-root" };
  }
  const modulePath = file.module?.modulePath;
  const moduleRoot = file.module?.root;
  const availableMappings = [...mappings];
  if (modulePath && moduleRoot !== undefined) availableMappings.push({ importPrefix: modulePath, root: moduleRoot });

  const matchingMappings = availableMappings
    .filter((mapping) => pathMatchesPrefix(specifier, mapping.importPrefix))
    .sort((a, b) => b.importPrefix.length - a.importPrefix.length);
  if (matchingMappings.length > 0) {
    const longest = matchingMappings[0].importPrefix.length;
    const candidates = [...new Map(
      matchingMappings.filter((mapping) => mapping.importPrefix.length === longest).map((mapping) => [mapping.root, mapping]),
    ).values()];
    if (candidates.length > 1) {
      return { status: "ambiguous", reason: "ambiguous-module", detail: "Import path matches multiple workspace module roots." };
    }
    const candidate = candidates[0];
    const suffix = specifier === candidate.importPrefix ? "" : specifier.slice(candidate.importPrefix.length + 1);
    const directory = resolveRepositoryPath(candidate.root, suffix);
    const groups = [...packageGroups.values()].filter((group) => group.path === directory && !group.name.endsWith("_test"));
    if (groups.length === 1 && groups[0].files.length === 1) {
      return { status: "internal", targets: groups[0].files, packageDirectory: null };
    }
    if (groups.length === 1 && groups[0].files.length > 1) {
      return { status: "internal", targets: [], packageDirectory: directory || "." };
    }
    if (groups.length > 1) {
      return { status: "ambiguous", reason: "ambiguous-module", detail: "The matched import directory contains multiple Go package names." };
    }
    return {
      status: "unresolved",
      reason: "file-not-found",
      detail: "The module path matched, but no source package was found at the corresponding directory.",
    };
  }

  const inactiveLocalModule = modules.find((goModule) =>
    goModule.modulePath && pathMatchesPrefix(specifier, goModule.modulePath) && knownLocalModules.has(goModule.root),
  );
  if (inactiveLocalModule) {
    return {
      status: "unresolved",
      reason: "workspace-package-not-linked",
      detail: "A matching repository module exists, but it is not linked by the active workspace or a local replace.",
    };
  }
  if (file.module && [...file.module.dependencies].some((dependency) => pathMatchesPrefix(specifier, dependency))) {
    return { status: "external", external: "package" };
  }
  const firstSegment = specifier.split("/")[0];
  if (!firstSegment.includes(".") && STANDARD_LIBRARY_ROOTS.has(firstSegment)) {
    return { status: "external", external: "builtin" };
  }
  return {
    status: "unresolved",
    reason: "file-not-found",
    detail: "Import did not match a source package, a declared dependency, or a recognized standard-library package.",
  };
}

function isOutsideRepositoryPath(value: string): boolean {
  return value === ".." || value.startsWith("../") || value.startsWith("/") || /^[A-Za-z]:\//.test(value);
}

function pathMatchesPrefix(value: string, prefix: string): boolean {
  return value === prefix || value.startsWith(`${prefix}/`);
}

function isWithin(candidate: string, directory: string): boolean {
  return directory === "" || candidate === directory || candidate.startsWith(`${directory}/`);
}

function extractSymbols(file: string, packageName: string, root: Node): UnifiedSymbol[] {
  const symbols: UnifiedSymbol[] = [];
  for (const node of root.descendantsOfType("function_declaration")) {
    const name = node.childForFieldName("name");
    if (name) symbols.push(makeSymbol(file, packageName, name, "function", `${name.text} function declaration`));
  }
  for (const node of root.descendantsOfType("method_declaration")) {
    const name = node.childForFieldName("name");
    if (!name) continue;
    const receiver = node.childForFieldName("receiver");
    const receiverType = receiver?.descendantsOfType("type_identifier")[0]?.text;
    const qualified = receiverType ? `${packageName}.${receiverType}.${name.text}` : `${packageName}.${name.text}`;
    symbols.push(makeSymbol(file, packageName, name, "method", `${qualified} method declaration`, qualified));
  }
  for (const node of root.descendantsOfType("type_spec")) {
    const name = node.childForFieldName("name");
    const declaredType = node.childForFieldName("type");
    if (!name || !declaredType) continue;
    if (declaredType.type !== "struct_type" && declaredType.type !== "interface_type") continue;
    const kind = declaredType.type === "struct_type" ? "class" : "interface";
    symbols.push(makeSymbol(file, packageName, name, kind, `${name.text} ${declaredType.type} declaration`));
    if (declaredType.type === "interface_type") {
      for (const method of declaredType.descendantsOfType("method_elem")) {
        const methodName = method.childForFieldName("name");
        if (!methodName) continue;
        const qualifiedName = `${packageName}.${name.text}.${methodName.text}`;
        symbols.push(makeSymbol(file, packageName, methodName, "method", `${qualifiedName} interface method signature`, qualifiedName));
      }
    }
  }
  return symbols;
}

function makeSymbol(
  file: string,
  packageName: string,
  node: Node,
  kind: UnifiedSymbol["kind"],
  evidence: string,
  qualifiedName = `${packageName}.${node.text}`,
): UnifiedSymbol {
  const firstCharacter = [...node.text][0];
  return {
    name: node.text,
    qualifiedName,
    kind,
    language: "go",
    location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
    exported: firstCharacter !== undefined
      && firstCharacter.toUpperCase() === firstCharacter
      && firstCharacter.toLowerCase() !== firstCharacter,
    evidence: [evidence],
    filePath: file,
    signature: undefined,
    docComment: undefined,
    metadata: {},
  };
}

function extractConcurrency(file: string, root: Node): Relationship[] {
  const relationships: Relationship[] = [];
  const evidenceByType: Readonly<Record<string, string>> = {
    go_statement: "goroutine launch syntax",
    send_statement: "channel send syntax",
    channel_type: "channel type syntax",
    select_statement: "select statement syntax",
  };
  for (const [nodeType, evidence] of Object.entries(evidenceByType)) {
    for (const node of root.descendantsOfType(nodeType)) {
      relationships.push(syntaxRelationship(file, node, evidence));
    }
  }
  for (const node of root.descendantsOfType("unary_expression")) {
    if (node.text.trimStart().startsWith("<-")) {
      relationships.push(syntaxRelationship(file, node, "channel receive syntax"));
    }
  }
  return relationships;
}

function syntaxRelationship(file: string, node: Node, evidence: string): Relationship {
  return {
    from: file,
    to: null,
    fromKind: "file",
    toKind: "file",
    kind: "reference",
    status: "possible",
    language: "go",
    location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
    evidence,
    filePath: file,
    metadata: {},
  };
}

function unquoteGoString(value: string): string | null {
  if (value.length < 2) return null;
  if (value[0] === "`" && value[value.length - 1] === "`") return value.slice(1, -1);
  if (value[0] !== '"' || value[value.length - 1] !== '"') return null;
  let result = "";
  for (let index = 1; index < value.length - 1; index += 1) {
    const current = value[index];
    if (current !== "\\") {
      result += current;
      continue;
    }
    index += 1;
    const escaped = value[index];
    if (escaped === undefined) return null;
    const simple: Readonly<Record<string, string>> = {
      a: "\u0007", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\u000b", "\\": "\\", '"': '"',
    };
    if (simple[escaped] !== undefined) {
      result += simple[escaped];
      continue;
    }
    const width = escaped === "x" ? 2 : escaped === "u" ? 4 : escaped === "U" ? 8 : /[0-7]/.test(escaped) ? 2 : 0;
    if (!width || index + width >= value.length) return null;
    const digits = escaped === "x" || escaped === "u" || escaped === "U"
      ? value.slice(index + 1, index + width + 1)
      : escaped + value.slice(index + 1, index + width + 1);
    const radix = escaped === "x" || escaped === "u" || escaped === "U" ? 16 : 8;
    if (!new RegExp(`^[${radix === 16 ? "0-9a-fA-F" : "0-7"}]{${radix === 16 ? width : 3}}$`).test(digits)) return null;
    const codePoint = Number.parseInt(digits, radix);
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return null;
    result += String.fromCodePoint(codePoint);
    index += width;
  }
  return result;
}

function compareSymbols(left: UnifiedSymbol, right: UnifiedSymbol): number {
  return left.location.file.localeCompare(right.location.file)
    || left.location.line - right.location.line
    || left.qualifiedName.localeCompare(right.qualifiedName);
}
