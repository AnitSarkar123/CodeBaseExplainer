import { lstatSync, readFileSync, type Stats } from "node:fs";
import nativePath from "node:path";
import { posix as path } from "node:path";
import type { Node } from "web-tree-sitter";
import type { CandidateFile } from "../walk.ts";
import { dedupeEdges } from "../graph.ts";
import type {
  Edge,
  ExternalKind,
  PackageRecord,
  Relationship,
  StatusCounts,
  UnifiedSymbol,
  UnifiedUnresolvedReference,
} from "../types.ts";
import { createTreeSitterParser } from "./tree-sitter.ts";
import type { StaticLanguageResult } from "./types.ts";

export type RustSource = { path: string; content: string };
type RustPackage = {
  root: string;
  name: string | null;
  dependencies: Map<string, string | null>;
  workspaceDependencies: Set<string>;
};
type RustUse = { specifier: string; line: number; modulePath: string[] };
type ParsedRustFile = {
  path: string;
  crateRoot: string;
  modulePath: string[];
  uses: RustUse[];
  symbols: UnifiedSymbol[];
  moduleDeclarations: { name: string; line: number; explicitPath: string | null; parentModulePath: string[] }[];
  inlineModules: string[][];
  traitImplementations: { typeName: string; traitName: string; line: number; evidence: string }[];
  macros: Relationship[];
};

const EMPTY_COUNTS = (): StatusCounts => ({
  seen: 0,
  internal: 0,
  external: 0,
  excluded: 0,
  unresolved: 0,
});
const BUILTIN_CRATES = new Set(["std", "core", "alloc", "proc_macro", "test"]);

export async function parseRust(
  root: string,
  candidates: readonly CandidateFile[],
): Promise<StaticLanguageResult> {
  const rustFiles = candidates
    .filter((candidate) => candidate.path.endsWith(".rs") && isRepositoryPath(candidate.path))
    .map((candidate) => ({ path: normalizePath(candidate.path), content: candidate.content }));
  const configs = readCargoMetadata(root, rustFiles);
  return analyzeRust([...rustFiles, ...configs]);
}

function readCargoMetadata(root: string, files: readonly RustSource[]): RustSource[] {
  const repositoryRoot = nativePath.resolve(root);
  const directories = new Set<string>([""]);
  for (const file of files) {
    let directory = path.dirname(file.path);
    while (directory !== "." && directory !== ".." && !directory.startsWith("../")) {
      directories.add(directory);
      directory = path.dirname(directory);
    }
  }

  const result: RustSource[] = [];
  for (const directory of directories) {
    const relativePath = directory ? `${directory}/Cargo.toml` : "Cargo.toml";
    let absolute = repositoryRoot;
    for (const component of relativePath.split("/")) {
      absolute = nativePath.join(absolute, component);
      let stat: Stats | undefined;
      try {
        stat = lstatSync(absolute, { throwIfNoEntry: false });
      } catch (error) {
        throw metadataError(relativePath, error);
      }
      if (!stat) break;
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing Rust metadata path "${relativePath}": symbolic links are not followed.`);
      }
      const final = component === "Cargo.toml";
      if (final ? !stat.isFile() : !stat.isDirectory()) break;
      if (final) {
        try {
          result.push({ path: relativePath, content: readFileSync(absolute, "utf8") });
        } catch (error) {
          throw metadataError(relativePath, error);
        }
      }
    }
  }
  return result;
}

function metadataError(file: string, error: unknown): Error {
  return new Error(`Failed to read Rust metadata "${file}": ${error instanceof Error ? error.message : String(error)}`);
}

export async function analyzeRust(files: readonly RustSource[]): Promise<StaticLanguageResult> {
  const sources = files
    .map((file) => ({ ...file, path: normalizePath(file.path) }))
    .filter((file) => file.path.endsWith(".rs") && isRepositoryPath(file.path))
    .sort((left, right) => left.path.localeCompare(right.path));
  const packages = files
    .map((file) => parseCargo(file))
    .filter((pkg): pkg is RustPackage => pkg !== null);
  const parser = await createTreeSitterParser("rust");
  const parsed: ParsedRustFile[] = [];
  const skipped: StaticLanguageResult["skipped"] = [];

  try {
    for (const source of sources) {
      const tree = parser.parse(source.content);
      if (!tree) {
        skipped.push({ path: source.path, reason: "syntax-error", detail: "Tree-sitter did not produce a Rust syntax tree." });
        continue;
      }
      try {
        if (tree.rootNode.hasError) {
          skipped.push({ path: source.path, reason: "syntax-error", detail: "Tree-sitter reported a Rust syntax error; partial results were omitted." });
          continue;
        }
        const crateRoot = findCrateRoot(source.path, sources, packages);
        const modulePath = modulePathFor(source.path, crateRoot);
        const symbols: UnifiedSymbol[] = [];
        const moduleDeclarations: ParsedRustFile["moduleDeclarations"] = [];
        const inlineModules: string[][] = [];
        const traitImplementations: ParsedRustFile["traitImplementations"] = [];
        const macros: Relationship[] = [];
        extractRustDeclarations(tree.rootNode, source.path, modulePath, symbols, moduleDeclarations, inlineModules);
        for (const node of tree.rootNode.descendantsOfType("impl_item")) {
          const names = node.namedChildren.filter((child) => child.type === "type_identifier");
          if (names.length >= 2) {
            const traitName = names[0].text;
            const typeName = names[names.length - 1].text;
            traitImplementations.push({
              typeName,
              traitName,
              line: node.startPosition.row + 1,
              evidence: `impl ${traitName} for ${typeName}`,
            });
          }
        }
        for (const node of tree.rootNode.descendantsOfType("macro_invocation")) {
          macros.push({
            from: source.path,
            to: null,
            fromKind: "file",
            toKind: "file",
            kind: "reference",
            status: "possible",
            language: "rust",
            location: {
              file: source.path,
              line: node.startPosition.row + 1,
              endLine: node.endPosition.row + 1,
            },
            evidence: node.text.split(/[!(]/, 1)[0]?.trim() ?? node.text,
            filePath: source.path,
            metadata: {},
          });
        }
        const uses = collectRustUses(tree.rootNode, modulePath);
        parsed.push({
          path: source.path,
          crateRoot,
          modulePath,
          uses,
          symbols,
          moduleDeclarations,
          inlineModules,
          traitImplementations,
          macros,
        });
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }

  const modules = buildModuleIndex(parsed);
  const edges: Edge[] = [];
  const relationships: Relationship[] = [];
  const unresolvedReferences: UnifiedUnresolvedReference[] = [];
  const externalReferences: StaticLanguageResult["externalReferences"] = [];
  const counts = EMPTY_COUNTS();
  const external: Record<ExternalKind, number> = { package: 0, builtin: 0, "outside-root": 0 };
  const unresolvedByReason: StaticLanguageResult["coverage"]["unresolvedByReason"] = {};

  const addUnresolved = (from: string, specifier: string, line: number, status: "possible" | "ambiguous", reason: string) => {
    counts.unresolved++;
    const key = status === "ambiguous" ? "ambiguous-language-reference" : "language-module-not-found";
    unresolvedByReason[key] = (unresolvedByReason[key] ?? 0) + 1;
    unresolvedReferences.push({
      from,
      specifier,
      status,
      reason,
      location: { file: from, line, endLine: line },
    });
  };

  for (const file of parsed) {
    const packageInfo = packages.find((pkg) =>
      pkg.root === "" ? file.crateRoot.startsWith("src/") : file.crateRoot.startsWith(`${pkg.root}/src/`),
    );
    relationships.push(...file.macros);
    for (const use of file.uses) {
      counts.seen++;
      const resolved = resolveUse(file, use, modules)
        ?? resolveLocalCargoDependency(file, use.specifier, packageInfo, packages, parsed, modules);
      if (resolved !== null) {
        counts.internal++;
        if (resolved.length > 1) {
          addUnresolved(file.path, use.specifier, use.line, "ambiguous", "The Rust module path matches multiple source files.");
          counts.internal--;
          continue;
        }
        const target = resolved[0];
        if (target && target !== file.path) {
          edges.push({
            source: file.path,
            target,
            kind: "import",
            typeOnly: false,
            specifier: use.specifier,
            line: use.line,
          });
        }
        continue;
      }
      const rootCrate = use.specifier.split("::")[0]?.replace(/^\{|\}$/g, "") ?? "";
      if (BUILTIN_CRATES.has(rootCrate)) {
        counts.external++;
        external.builtin++;
        externalReferences.push({ from: file.path, specifier: use.specifier, line: use.line, kind: "builtin" });
      } else if (packageInfo?.dependencies.has(rootCrate)) {
        const dependencyRoot = localDependencyRoot(packageInfo, rootCrate, packages);
        if (dependencyRoot === null && !packageInfo.workspaceDependencies.has(rootCrate)) {
          counts.external++;
          external.package++;
          externalReferences.push({ from: file.path, specifier: use.specifier, line: use.line, kind: "package" });
        } else {
          addUnresolved(file.path, use.specifier, use.line, "possible", "The local Cargo dependency has no analyzed library source.");
        }
      } else {
        addUnresolved(file.path, use.specifier, use.line, "possible", "The use path did not resolve to an analyzed module or declared Cargo dependency.");
      }
    }

    for (const declaration of file.moduleDeclarations) {
      counts.seen++;
      const target = resolveDeclaredModule(file, declaration, parsed);
      if (target.length === 1) {
        counts.internal++;
        const resolvedPath = target[0];
        if (resolvedPath && resolvedPath !== file.path) {
          edges.push({
            source: file.path,
            target: resolvedPath,
            kind: "import",
            typeOnly: false,
            specifier: declaration.name,
            line: declaration.line,
          });
        }
      } else if (target.length > 1) {
        addUnresolved(file.path, declaration.name, declaration.line, "ambiguous", "The module declaration matches multiple Rust source files.");
      } else {
        addUnresolved(file.path, declaration.name, declaration.line, "possible", "No analyzed Rust source file matches this module declaration.");
      }
    }
  }

  for (const file of parsed) {
    for (const implementation of file.traitImplementations) {
      const traitMatches = parsed
        .filter((candidate) => candidate.crateRoot === file.crateRoot)
        .flatMap((candidate) => candidate.symbols)
        .filter((symbol) => symbol.kind === "trait" && symbol.name === implementation.traitName);
      const target = traitMatches.length === 1 ? traitMatches[0] : null;
      const type = file.symbols.find((symbol) => symbol.name === implementation.typeName && symbol.kind === "class");
      const status = target ? "resolved" : traitMatches.length > 1 ? "ambiguous" : "possible";
      relationships.push({
        from: type?.qualifiedName ?? implementation.typeName,
        to: target?.qualifiedName ?? null,
        fromKind: "symbol",
        toKind: "symbol",
        kind: "reference",
        status,
        language: "rust",
        location: { file: file.path, line: implementation.line, endLine: implementation.line },
        evidence: implementation.evidence,
        filePath: file.path,
        metadata: {},
      });
      if (status !== "resolved") {
        unresolvedReferences.push({
          from: file.path,
          specifier: implementation.traitName,
          status: status === "ambiguous" ? "ambiguous" : "possible",
          reason: status === "ambiguous"
            ? "Multiple local traits match this implementation."
            : "The implemented trait is not declared in the analyzed source.",
          location: { file: file.path, line: implementation.line, endLine: implementation.line },
        });
      }
    }
  }

  const cratePackages: PackageRecord[] = packages.flatMap((pkg) => {
    const crateFiles = parsed.filter((file) =>
      pkg.root === "" ? file.crateRoot.startsWith("src/") : file.crateRoot.startsWith(`${pkg.root}/src/`),
    );
    if (crateFiles.length === 0) return [];
    return [{
      path: pkg.root || ".",
      language: "rust",
      name: pkg.name,
      frameworks: [],
      entryPoints: crateFiles.filter((file) =>
        file.path === file.crateRoot && path.basename(file.path) === "main.rs" ||
        /\/src\/bin\/[^/]+\.rs$/.test(`/${file.path}`),
      )
        .map((file) => file.path).sort(),
    }];
  });
  if (packages.length === 0) {
    for (const crateRoot of new Set(parsed.map((file) => file.crateRoot))) {
      cratePackages.push({
        path: path.dirname(crateRoot) === "." ? "." : path.dirname(crateRoot),
        language: "rust",
        name: null,
        frameworks: [],
        entryPoints: path.basename(crateRoot) === "main.rs" ? [crateRoot] : [],
      });
    }
  }

  return {
    language: "rust",
    files: parsed.map((file) => file.path).sort(),
    skipped: skipped.sort((left, right) => left.path.localeCompare(right.path)),
    edges: dedupeEdges(edges),
    symbols: parsed.flatMap((file) => file.symbols).sort((a, b) =>
      a.location.file.localeCompare(b.location.file) || a.location.line - b.location.line || a.name.localeCompare(b.name),
    ),
    relationships,
    unresolvedReferences,
    externalReferences,
    packages: cratePackages,
    coverage: { imports: counts, external, unresolvedByReason },
  };
}

function parseCargo(file: RustSource): RustPackage | null {
  if (path.basename(file.path) !== "Cargo.toml") return null;
  const root = path.dirname(file.path) === "." ? "" : path.dirname(file.path);
  let name: string | null = null;
  let section = "";
  const dependencies = new Map<string, string | null>();
  const workspaceDependencies = new Set<string>();
  let dependencyName: string | null = null;
  for (const rawLine of file.content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const table = /^\[([^\]]+)\]$/.exec(line)?.[1];
    if (table) {
      section = table;
      dependencyName = /^(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/.exec(table)?.[1] ?? null;
      continue;
    }
    if (section === "package") {
      const match = /^name\s*=\s*["']([^"']+)["']/.exec(line);
      if (match) name = match[1];
    }
    if (/^(?:dev-|build-)?dependencies$/.test(section) || /\.dependencies(?:\.|$)/.test(section)) {
      const assignment = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
      if (assignment) {
        const dependency = assignment[1].replaceAll("-", "_");
        dependencyName = dependency;
        const localPath = /\bpath\s*=\s*["']([^"']+)["']/.exec(assignment[2])?.[1];
        if (/\bworkspace\s*=\s*true\b/.test(assignment[2])) workspaceDependencies.add(dependency);
        dependencies.set(dependency, localPath === undefined
          ? null
          : normalizeCargoPath(root, localPath));
      } else if (dependencyName) {
        const localPath = /^path\s*=\s*["']([^"']+)["']/.exec(line)?.[1];
        if (localPath !== undefined) dependencies.set(dependencyName, normalizeCargoPath(root, localPath));
        if (/^workspace\s*=\s*true\b/.test(line)) workspaceDependencies.add(dependencyName);
      }
    }
  }
  return { root, name, dependencies, workspaceDependencies };
}

function normalizeCargoPath(packageRoot: string, localPath: string): string {
  return path.normalize(path.join(packageRoot, localPath));
}

function resolveLocalCargoDependency(
  file: ParsedRustFile,
  specifier: string,
  packageInfo: RustPackage | undefined,
  packages: readonly RustPackage[],
  files: readonly ParsedRustFile[],
  modules: ReadonlyMap<string, string[]>,
): string[] | null {
  if (!packageInfo) return null;
  const components = specifier.split("::").filter(Boolean);
  const alias = components[0]?.replaceAll("-", "_");
  if (!alias || !packageInfo.dependencies.has(alias)) return null;
  const dependencyRoot = localDependencyRoot(packageInfo, alias, packages);
  if (dependencyRoot === null || dependencyRoot === undefined) return null;
  const dependencyCrate = files.find((candidate) =>
    candidate.crateRoot === `${dependencyRoot}/src/lib.rs` ||
    candidate.crateRoot === `${dependencyRoot}/src/main.rs`,
  )?.crateRoot;
  if (!dependencyCrate) return null;
  const moduleSegments = components.slice(1);
  for (let length = moduleSegments.length; length > 0; length--) {
    const targets = modules.get(`${dependencyCrate}\0${moduleSegments.slice(0, length).join("::")}`);
    if (targets) return targets;
  }
  return [dependencyCrate];
}

function localDependencyRoot(
  packageInfo: RustPackage,
  alias: string,
  packages: readonly RustPackage[],
): string | null {
  const declaredPath = packageInfo.dependencies.get(alias);
  if (declaredPath !== undefined && declaredPath !== null) return declaredPath;
  if (!packageInfo.workspaceDependencies.has(alias)) return null;
  return packages.find((candidate) =>
    candidate.root === "" && candidate.dependencies.has(alias),
  )?.dependencies.get(alias) ?? null;
}

function findCrateRoot(file: string, sources: readonly RustSource[], packages: readonly RustPackage[]): string {
  const cargoPackage = packages
    .filter((item) => item.root === "" || file === item.root || file.startsWith(`${item.root}/`))
    .sort((a, b) => b.root.length - a.root.length)[0];
  if (cargoPackage) {
    const src = cargoPackage.root ? `${cargoPackage.root}/src/` : "src/";
    if (file.startsWith(src)) {
      const relative = file.slice(src.length);
      if (["lib.rs", "main.rs"].includes(relative) || /^bin\/[^/]+\.rs$/.test(relative)) return file;
      const rootFile = `${src}lib.rs`;
      if (sources.some((source) => source.path === rootFile)) return rootFile;
      const mainFile = `${src}main.rs`;
      if (sources.some((source) => source.path === mainFile)) return mainFile;
    }
  }
  const sourceRoot = sources
    .map((source) => source.path)
    .filter((source) =>
      source === "src/lib.rs" || source === "src/main.rs" ||
      source.endsWith("/src/lib.rs") || source.endsWith("/src/main.rs"),
    )
    .filter((source) => file.startsWith(`${path.dirname(source)}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (sourceRoot) return sourceRoot;
  const directory = path.dirname(file);
  const possibleRoot = `${directory === "." ? "" : `${directory}/`}mod.rs`;
  if (sources.some((source) => source.path === possibleRoot)) return possibleRoot;
  return file;
}

function modulePathFor(file: string, crateRoot: string): string[] {
  if (file === crateRoot) return [];
  const rootDirectory = path.dirname(crateRoot) === "." ? "" : path.dirname(crateRoot);
  let relative = file.startsWith(rootDirectory ? `${rootDirectory}/` : "")
    ? file.slice(rootDirectory ? rootDirectory.length + 1 : 0)
    : path.basename(file);
  relative = relative.replace(/(?:^|\/)mod\.rs$/, "").replace(/\.rs$/, "");
  return relative.split("/").filter(Boolean);
}

function extractRustDeclarations(
  root: Node,
  file: string,
  modulePath: readonly string[],
  symbols: UnifiedSymbol[],
  declarations: ParsedRustFile["moduleDeclarations"],
  inlineModules: string[][],
): void {
  const visit = (node: Node, scopes: readonly string[]): void => {
    if (node.type === "mod_item") {
      const nameNode = node.namedChildren.find((child) => child.type === "identifier");
      if (nameNode && !node.namedChildren.some((child) => child.type === "declaration_list")) {
        const pathAttributeNode = node.namedChildren.find((child) => child.type === "attribute_item")
          ?? (node.previousNamedSibling?.type === "attribute_item" ? node.previousNamedSibling : null);
        const pathAttribute = pathAttributeNode
          ? /path\s*=\s*["']([^"']+)["']/.exec(pathAttributeNode.text)?.[1] ?? null
          : null;
        declarations.push({
          name: nameNode.text,
          line: node.startPosition.row + 1,
          explicitPath: pathAttribute,
          parentModulePath: [...scopes],
        });
      }
      if (nameNode) {
        symbols.push(makeRustSymbol(nameNode.text, [...scopes, nameNode.text].join("::"), "module", file, node, hasPublic(node)));
        const body = node.namedChildren.find((child) => child.type === "declaration_list");
        if (body) {
          inlineModules.push([...scopes, nameNode.text]);
          visit(body, [...scopes, nameNode.text]);
        }
      }
      return;
    }
    const declarationTypes = [
      "function_item", "function_signature_item", "struct_item", "enum_item", "union_item",
      "trait_item", "type_item", "const_item", "static_item",
    ];
    if (declarationTypes.includes(node.type)) {
      const nameNode = node.namedChildren.find((child) =>
        ["identifier", "type_identifier"].includes(child.type),
      );
      if (nameNode) {
        const kind: UnifiedSymbol["kind"] = node.type === "enum_item"
          ? "enum"
          : node.type === "struct_item" || node.type === "union_item"
            ? "class"
            : node.type === "trait_item"
              ? "trait"
              : node.type === "function_item" || node.type === "function_signature_item"
                ? (scopes.length > modulePath.length ? "method" : "function")
                : "variable";
        const qualified = [...scopes, nameNode.text].join("::");
        symbols.push(makeRustSymbol(nameNode.text, qualified, kind, file, node, hasPublic(node)));
      }
    }
    if (node.type === "impl_item") {
      const body = node.namedChildren.find((child) => child.type === "declaration_list");
      if (body) {
        const type = node.namedChildren.filter((child) => child.type === "type_identifier").at(-1)?.text ?? "";
        visit(body, [...scopes, type]);
      }
      return;
    }
    if (node.type === "trait_item") {
      const name = node.namedChildren.find((child) => child.type === "type_identifier")?.text;
      const body = node.namedChildren.find((child) => child.type === "declaration_list");
      if (body && name) visit(body, [...scopes, name]);
      return;
    }
    for (const child of node.namedChildren) visit(child, scopes);
  };
  visit(root, [...modulePath]);
}

function makeRustSymbol(
  name: string,
  qualifiedName: string,
  kind: UnifiedSymbol["kind"],
  file: string,
  node: Node,
  exported: boolean,
): UnifiedSymbol {
  return {
    name,
    qualifiedName,
    kind,
    language: "rust",
    location: { file, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 },
    exported,
    evidence: [node.text.split(/\r?\n/, 1)[0].trim()],
    filePath: file,
    signature: undefined,
    docComment: undefined,
    metadata: {},
  };
}

function hasPublic(node: Node): boolean {
  return node.namedChildren.some((child) => child.type === "visibility_modifier" && child.text.trim() === "pub");
}

function buildModuleIndex(files: readonly ParsedRustFile[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const file of files) {
    if (file.path === file.crateRoot) index.set(`${file.crateRoot}\0`, [file.path]);
  }
  let added = true;
  while (added) {
    added = false;
    for (const file of files) {
      if (!index.has(`${file.crateRoot}\0${file.modulePath.join("::")}`)) continue;
      for (const declaration of file.moduleDeclarations) {
        const modulePath = [...declaration.parentModulePath, declaration.name];
        const key = `${file.crateRoot}\0${modulePath.join("::")}`;
        if (index.has(key)) continue;
        const targets = resolveDeclaredModule(file, declaration, files);
        if (targets.length) {
          index.set(key, targets);
          added = true;
        }
      }
    }
  }
  return index;
}

function resolveDeclaredModule(
  file: ParsedRustFile,
  declaration: ParsedRustFile["moduleDeclarations"][number],
  files: readonly ParsedRustFile[],
): string[] {
  if (declaration.explicitPath) {
    const explicit = path.normalize(path.join(moduleDirectory(file, declaration.parentModulePath), declaration.explicitPath));
    return files.filter((candidate) => candidate.path === explicit).map((candidate) => candidate.path);
  }
  const baseDirectory = moduleDirectory(file, declaration.parentModulePath);
  const candidates = [
    path.join(baseDirectory, `${declaration.name}.rs`),
    path.join(baseDirectory, declaration.name, "mod.rs"),
  ];
  return files
    .filter((candidate) => candidate.crateRoot === file.crateRoot && candidates.includes(candidate.path))
    .map((candidate) => candidate.path);
}

function moduleDirectory(file: ParsedRustFile, parentModulePath: readonly string[]): string {
  const parentDirectory = path.basename(file.path) === "mod.rs" || file.path === file.crateRoot
    ? path.dirname(file.path)
    : path.join(path.dirname(file.path), path.basename(file.path, ".rs"));
  const inlineSegments = parentModulePath.slice(file.modulePath.length);
  return path.join(parentDirectory, ...inlineSegments);
}

function collectRustUses(root: Node, modulePath: readonly string[]): RustUse[] {
  const uses: RustUse[] = [];
  const visit = (node: Node, scopes: readonly string[]) => {
    if (node.type === "use_declaration") {
      uses.push({
        specifier: node.text.replace(/^(?:pub(?:\([^)]*\))?\s+)?use\s+/, "").replace(/;\s*$/, "").trim(),
        line: node.startPosition.row + 1,
        modulePath: [...scopes],
      });
      return;
    }
    if (node.type === "mod_item") {
      const name = node.namedChildren.find((child) => child.type === "identifier")?.text;
      const body = node.namedChildren.find((child) => child.type === "declaration_list");
      if (name && body) visit(body, [...scopes, name]);
      return;
    }
    for (const child of node.namedChildren) visit(child, scopes);
  };
  visit(root, modulePath);
  return uses;
}

function resolveUse(
  file: ParsedRustFile,
  use: RustUse,
  modules: ReadonlyMap<string, string[]>,
): string[] | null {
  const specifier = use.specifier;
  const clean = specifier.replace(/\{[\s\S]*$/, "").replace(/::$/, "").trim();
  const components = clean.split("::").filter(Boolean);
  if (!["crate", "self", "super"].includes(components[0] ?? "")) return null;
  let moduleSegments: string[];
  if (components[0] === "crate") moduleSegments = components.slice(1);
  else if (components[0] === "self") moduleSegments = [...use.modulePath, ...components.slice(1)];
  else if (components[0] === "super") {
    let parent = [...use.modulePath];
    let cursor = 0;
    while (components[cursor] === "super") {
      parent = parent.slice(0, -1);
      cursor++;
    }
    if (cursor > use.modulePath.length) return null;
    moduleSegments = [...parent, ...components.slice(cursor)];
  } else return [];

  for (let length = moduleSegments.length; length > 0; length--) {
    const found = modules.get(`${file.crateRoot}\0${moduleSegments.slice(0, length).join("::")}`);
    if (found) return found;
  }
  if (moduleSegments.length === 0) return modules.get(`${file.crateRoot}\0`) ?? null;
  return null;
}

function normalizePath(file: string): string {
  return path.normalize(file.replace(/\\/g, "/")).replace(/^\.\/+/, "");
}

function isRepositoryPath(file: string): boolean {
  return file !== ".." && !file.startsWith("../") && !path.isAbsolute(file);
}
