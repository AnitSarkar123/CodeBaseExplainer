import { statSync } from "node:fs";
import path from "node:path";
import { Project, ts } from "ts-morph";
import { extractExports, extractImports } from "./extract.ts";
import { extractTsSymbols } from "./ts-symbols.ts";
import { dedupeEdges, fanCounts } from "./graph.ts";
import { createResolver } from "./resolve.ts";
import {
  SCHEMA_VERSION,
  type Coverage,
  type Edge,
  type ImportStatus,
  type ParseResult,
  type ParsedFile,
  type Route,
  type SkippedFile,
  type StatusCounts,
  type PackageRecord,
  type UnifiedSymbol,
  type Relationship,
  type UnifiedUnresolvedReference,
  type LanguageId,
  type UnresolvedReason,
} from "./types.ts";
import type { Role } from "../roles.ts";
import type { AdapterFile } from "./adapters/types.ts";
import { walkRepository, withinProject, type WalkResult } from "./walk.ts";
import { isPythonFile, parsePythonSelection } from "./python.ts";
import { getLanguageAdapter } from "./registry.ts";
import { parseStaticLanguages } from "./static-languages/index.ts";
import type { WalkOptions } from "./walk.ts";

export type Selection = { root: string; walk: WalkResult };

export async function parseRepository(directory: string, options: WalkOptions = {}): Promise<ParseResult> {
  return parseSelection(selectFiles(directory, options));
}

// Selecting and parsing are separate calls so a caller can report which one
// it's in; together they are exactly parseRepository.
export function selectFiles(directory: string, options: WalkOptions = {}): Selection {
  const root = path.resolve(directory);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Not a directory: ${root}`);
  }
  return { root, walk: walkRepository(root, options) };
}

export async function parseSelection({ root, walk }: Selection): Promise<ParseResult> {
  const pythonCandidates = walk.candidates.filter((candidate) => isPythonFile(candidate.path));
  const python = await parsePythonSelection(root, pythonCandidates);
  const nativeCandidates = walk.candidates.filter((candidate) => {
    const language = getLanguageAdapter(candidate.path)?.id;
    return language === "go" || language === "rust" || language === "java" || language === "c" || language === "cpp";
  });
  const native = await parseStaticLanguages(root, nativeCandidates);
  const nativeFiles = native.flatMap((result) => result.files);
  const nativeSkipped = native.flatMap((result) => result.skipped);
  const byLanguage = initialLanguageCoverage(walk);
  const pythonReport = languageCoverageFor(byLanguage, "python");
  pythonReport.parsed = pythonCandidates.length;
  pythonReport.imports = {
    seen: python.coverage.seen,
    internal: python.coverage.internal,
    external: python.coverage.external,
    excluded: 0,
    unresolved: python.coverage.unresolved,
  };
  pythonReport.external.package = python.coverage.package;
  pythonReport.external.builtin = python.coverage.builtin;
  pythonReport.unresolvedByReason = { ...python.coverage.unresolvedByReason };
  for (const result of native) {
    const report = languageCoverageFor(byLanguage, result.language);
    report.parsed += result.files.length;
    report.skipped += result.skipped.length;
    report.imports = { ...result.coverage.imports };
    report.external = { ...result.coverage.external };
    report.unresolvedByReason = { ...result.coverage.unresolvedByReason };
  }

  // Parsing only: no lib, no type resolution. Imports are resolved separately
  // so every outcome can be classified rather than left to the compiler.
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    compilerOptions: { allowJs: true, noLib: true, noResolve: true, types: [] },
  });
  const sourceFiles = walk.candidates.filter((candidate) => {
    const language = getLanguageAdapter(candidate.path)?.id;
    return language === "typescript" || language === "javascript";
  }).map((candidate) => ({
    candidate,
    sourceFile: project.createSourceFile(candidate.absolutePath, candidate.content, { overwrite: true }),
  }));
  const program = project.getProgram();

  const skipped: SkippedFile[] = [...walk.skipped, ...nativeSkipped];
  const parsed: typeof sourceFiles = [];
  for (const entry of sourceFiles) {
    const [first, ...rest] = program.getSyntacticDiagnostics(entry.sourceFile);
    if (!first) {
      parsed.push(entry);
      languageCoverageFor(byLanguage, languageIdForFile(entry.candidate.path)).parsed++;
      continue;
    }
    // A file that doesn't parse cleanly would give a partial import list. Absent beats approximate.
    const message = ts.flattenDiagnosticMessageText(first.compilerObject.messageText, " ");
    skipped.push({
      path: entry.candidate.path,
      reason: "syntax-error",
      detail: `line ${first.getLineNumber() ?? "?"}: ${message}${rest.length ? ` (+${rest.length} more)` : ""}`,
    });
    languageCoverageFor(byLanguage, languageIdForFile(entry.candidate.path)).skipped++;
  }
  skipped.sort((a, b) => a.path.localeCompare(b.path));

  const resolver = createResolver({
    root,
    nodes: new Set(parsed.map((entry) => entry.candidate.path)),
    skipped: new Map(skipped.map((file) => [file.path, file])),
    excludedDirectories: walk.excludedDirectories,
    workspacePackages: walk.workspacePackages,
    sampled: !walk.sampling.complete,
  });

  const coverage: Coverage["imports"] = {
    total: {
      seen: python.coverage.seen,
      internal: python.coverage.internal,
      external: python.coverage.external,
      excluded: 0,
      unresolved: python.coverage.unresolved,
    },
    byKind: {
      import: {
        seen: python.coverage.seen,
        internal: python.coverage.internal,
        external: python.coverage.external,
        excluded: 0,
        unresolved: python.coverage.unresolved,
      },
      "re-export": emptyCounts(),
      "dynamic-import": emptyCounts(),
      require: emptyCounts(),
    },
    external: { package: python.coverage.package, builtin: python.coverage.builtin, "outside-root": 0 },
    excluded: {},
    unresolvedByReason: {},
    unresolved: [],
  };
  const rawEdges: Edge[] = [...python.edges, ...native.flatMap((result) => result.edges)];
  const exportsOf = new Map<string, string[]>();
  const externalReferences: {
    from: string;
    specifier: string;
    line: number;
    kind: "builtin" | "package" | "outside-root";
  }[] = [];

  for (const reference of python.coverage.unresolvedReferences) {
    coverage.unresolvedByReason[reference.reason] =
      (coverage.unresolvedByReason[reference.reason] ?? 0) + 1;
    coverage.unresolved.push({
      from: reference.from,
      specifier: reference.specifier,
      kind: "import",
      line: reference.line,
      reason: reference.reason,
      detail: reference.detail,
    });
  }
  for (const result of native) {
    coverage.total.seen += result.coverage.imports.seen;
    coverage.total.internal += result.coverage.imports.internal;
    coverage.total.external += result.coverage.imports.external;
    coverage.total.unresolved += result.coverage.imports.unresolved;
    coverage.byKind.import.seen += result.coverage.imports.seen;
    coverage.byKind.import.internal += result.coverage.imports.internal;
    coverage.byKind.import.external += result.coverage.imports.external;
    coverage.byKind.import.unresolved += result.coverage.imports.unresolved;
    for (const kind of ["package", "builtin", "outside-root"] as const) {
      coverage.external[kind] += result.coverage.external[kind];
    }
    for (const reason of [
      "language-module-not-found",
      "ambiguous-language-reference",
      "unresolved-include",
    ] as const) {
      coverage.unresolvedByReason[reason] =
        (coverage.unresolvedByReason[reason] ?? 0) + (result.coverage.unresolvedByReason[reason] ?? 0);
    }
    for (const reference of result.unresolvedReferences) {
      const reason: UnresolvedReason = reference.status === "ambiguous"
        ? "ambiguous-language-reference"
        : result.language === "c" || result.language === "cpp"
          ? "unresolved-include"
          : "language-module-not-found";
      coverage.unresolved.push({
        from: reference.from,
        specifier: reference.specifier,
        kind: "import",
        line: reference.location.line,
        reason,
        detail: reference.reason,
      });
    }
  }

  const tsSymbols: UnifiedSymbol[] = [];
  for (const { candidate, sourceFile } of parsed) {
    exportsOf.set(candidate.path, extractExports(sourceFile));
    const language = languageIdForFile(candidate.path);
    if (language === "typescript" || language === "javascript") {
      tsSymbols.push(...extractTsSymbols(sourceFile, candidate.path, language));
    }
    for (const found of extractImports(sourceFile)) {
      const specifier = found.literal ? found.specifier : found.expression;
      const outcome: ImportStatus = found.literal
        ? resolver.resolve(candidate.absolutePath, found.specifier, found.kind)
        : {
            status: "unresolved",
            reason: found.kind === "require" ? "non-literal-require" : "non-literal-dynamic-import",
            detail: "the path is computed at runtime",
          };
      recordLanguageImport(byLanguage, languageIdForFile(candidate.path), outcome);

      coverage.total.seen++;
      coverage.byKind[found.kind].seen++;
      coverage.total[outcome.status]++;
      coverage.byKind[found.kind][outcome.status]++;

      switch (outcome.status) {
        case "internal":
          rawEdges.push({
            source: candidate.path,
            target: outcome.target,
            kind: found.kind,
            typeOnly: found.typeOnly,
            specifier,
            line: found.line,
          });
          break;
        case "external":
          coverage.external[outcome.external]++;
          externalReferences.push({
            from: candidate.path,
            specifier,
            line: found.line,
            kind: outcome.external,
          });
          break;
        case "excluded":
          coverage.excluded[outcome.reason] = (coverage.excluded[outcome.reason] ?? 0) + 1;
          break;
        case "unresolved":
          coverage.unresolvedByReason[outcome.reason] = (coverage.unresolvedByReason[outcome.reason] ?? 0) + 1;
          coverage.unresolved.push({
            from: candidate.path,
            specifier,
            kind: found.kind,
            line: found.line,
            reason: outcome.reason,
            detail: outcome.detail,
          });
          break;
      }
    }
  }

  const edges = dedupeEdges(rawEdges);
  const paths = [
    ...parsed.map((entry) => entry.candidate.path),
    ...pythonCandidates.map((candidate) => candidate.path),
    ...nativeFiles,
  ];
  const fan = fanCounts(paths, edges);
  const conventions = applyAdapters(walk, parsed, skipped);
  const pythonExports = new Map<string, string[]>();
  for (const symbol of python.symbols) {
    if (!symbol.exported || symbol.kind === "module" || symbol.kind === "package" || symbol.kind === "method") continue;
    const names = pythonExports.get(symbol.file) ?? [];
    names.push(symbol.name);
    pythonExports.set(symbol.file, [...new Set(names)]);
  }
  const javascriptFiles: ParsedFile[] = parsed
    .map(({ candidate }) => ({
      path: candidate.path,
      module: candidate.module,
      lines: candidate.lines,
      bytes: candidate.bytes,
      hash: candidate.hash,
      fanIn: fan.get(candidate.path)?.fanIn ?? 0,
      fanOut: fan.get(candidate.path)?.fanOut ?? 0,
      reachedBy: candidate.reachedBy,
      role: conventions.roles.get(candidate.path) ?? null,
      exports: exportsOf.get(candidate.path) ?? [],
    }))
    ;
  const pythonFiles: ParsedFile[] = pythonCandidates.map((candidate) => ({
    path: candidate.path,
    module: candidate.module,
    lines: candidate.lines,
    bytes: candidate.bytes,
    hash: candidate.hash,
    fanIn: fan.get(candidate.path)?.fanIn ?? 0,
    fanOut: fan.get(candidate.path)?.fanOut ?? 0,
    reachedBy: candidate.reachedBy,
    role: null,
    exports: pythonExports.get(candidate.path) ?? [],
  }));
  const nativeExports = new Map<string, string[]>();
  for (const symbol of native.flatMap((result) => result.symbols)) {
    if (!symbol.exported) continue;
    const names = nativeExports.get(symbol.location.file) ?? [];
    if (!names.includes(symbol.name)) names.push(symbol.name);
    nativeExports.set(symbol.location.file, names);
  }
  const candidatesByPath = new Map(walk.candidates.map((candidate) => [candidate.path, candidate]));
  const nativeParsedFiles: ParsedFile[] = nativeFiles.flatMap((filePath) => {
    const candidate = candidatesByPath.get(filePath);
    if (!candidate) throw new Error(`Missing walked source for parsed file ${filePath}`);
    return [{
      path: candidate.path,
      module: candidate.module,
      lines: candidate.lines,
      bytes: candidate.bytes,
      hash: candidate.hash,
      fanIn: fan.get(candidate.path)?.fanIn ?? 0,
      fanOut: fan.get(candidate.path)?.fanOut ?? 0,
      reachedBy: candidate.reachedBy,
      role: null,
      exports: nativeExports.get(candidate.path) ?? [],
    }];
  });
  const files = [...javascriptFiles, ...pythonFiles, ...nativeParsedFiles].sort((a, b) => a.path.localeCompare(b.path));

  const omittedBySampling = walk.sampling?.omittedFiles ?? 0;
  if (files.length + skipped.length + omittedBySampling !== walk.found) {
    throw new Error(
      `Coverage doesn't add up: found ${walk.found}, parsed ${files.length}, skipped ${skipped.length}, sampled out ${omittedBySampling}`,
    );
  }

  const directories = [...new Set(files.map((file) => file.module))]
    .sort((a, b) => a.localeCompare(b))
    .map((directory) => ({ path: directory }));
  const packages: PackageRecord[] = [];
  for (const project of walk.projects) {
    packages.push({
      path: project.path,
      language: "typescript",
      name: null,
      frameworks: [project.adapter],
      entryPoints: [],
    });
  }
  for (const project of python.projects) {
    packages.push({
      path: project.path,
      language: "python",
      name: project.name,
      frameworks: project.frameworks,
      entryPoints: project.entryPoints,
    });
  }
  for (const result of native) packages.push(...result.packages);
  const unifiedSymbols: UnifiedSymbol[] = python.symbols.map((symbol) => ({
    name: symbol.name,
    qualifiedName: symbol.qualifiedName,
    kind: symbol.kind,
    language: "python",
    location: { file: symbol.file, line: symbol.line, endLine: symbol.endLine },
    exported: symbol.exported,
    evidence: [...symbol.decorators, ...symbol.bases, ...symbol.annotations],
    filePath: symbol.file,
    signature: undefined,
    docComment: undefined,
    metadata: {},
  }));
  unifiedSymbols.push(...native.flatMap((result) => result.symbols));
  // TypeScript and JavaScript come last so the array stays grouped by language
  // family, and sorted by file then line like the other parsers emit them.
  unifiedSymbols.push(...tsSymbols);
  const nativeEdgePaths = new Set(native.flatMap((result) => result.edges)
    .map((edge) => `${edge.source}\0${edge.target}`));
  const relationships: Relationship[] = [
    ...python.relationships,
    ...native.flatMap((result) => result.relationships.filter((relationship) =>
      relationship.kind !== "import" ||
      (
        relationship.status === "resolved" &&
        relationship.to !== null &&
        !nativeEdgePaths.has(`${relationship.from}\0${relationship.to}`)
      ),
    )),
  ];
  for (const edge of edges.filter((item) => !isPythonFile(item.source))) {
    relationships.push({
      from: edge.source,
      to: edge.target,
      fromKind: "file",
      toKind: "file",
      kind: "import",
      status: "resolved",
      language: languageIdForFile(edge.source),
      location: { file: edge.source, line: edge.line, endLine: edge.line },
      evidence: edge.specifier,
      filePath: edge.source,
      metadata: {},
    });
  }
  for (const reference of externalReferences) {
    relationships.push({
      from: reference.from,
      to: null,
      fromKind: "file",
      toKind: "file",
      kind: "import",
      status: "external",
      language: languageIdForFile(reference.from),
      location: { file: reference.from, line: reference.line, endLine: reference.line },
      evidence: reference.specifier,
      filePath: reference.from,
      metadata: {},
    });
  }
  const unresolvedReferences: UnifiedUnresolvedReference[] = [
    ...python.coverage.unresolvedReferences.map((reference) => ({
      from: reference.from,
      specifier: reference.specifier,
      status: reference.status,
      reason: reference.detail,
      location: { file: reference.from, line: reference.line, endLine: reference.line },
    })),
    ...native.flatMap((result) => result.unresolvedReferences),
  ];
  for (const reference of native.flatMap((result) => result.unresolvedReferences)) {
    relationships.push({
      from: reference.from,
      to: null,
      fromKind: "file",
      toKind: "file",
      kind: "import",
      status: reference.status === "ambiguous" ? "ambiguous" : reference.status === "possible" ? "possible" : "unresolved",
      language: languageIdForFile(reference.from),
      location: reference.location,
      evidence: reference.specifier,
      filePath: reference.from,
      metadata: {},
    });
  }
  for (const reference of native.flatMap((result) => result.externalReferences)) {
    relationships.push({
      from: reference.from,
      to: null,
      fromKind: "file",
      toKind: "file",
      kind: "import",
      status: "external",
      language: languageIdForFile(reference.from),
      location: { file: reference.from, line: reference.line, endLine: reference.line },
      evidence: reference.specifier,
      filePath: reference.from,
      metadata: {},
    });
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    root,
    projects: walk.projects,
    files,
    edges,
    routes: [...conventions.routes, ...python.routes].sort(
      (a, b) => a.pattern.localeCompare(b.pattern) || a.method.localeCompare(b.method) || a.file.localeCompare(b.file),
    ),
    coverage: {
      ingestion: {
        languages: walk.ingestion.languages,
        generatedFiles: walk.ingestion.generatedFiles,
        binaryFiles: walk.ingestion.binaryFiles,
        monorepo: walk.ingestion.monorepo
          || new Set(native.flatMap((result) => result.packages.map((pkg) => pkg.path))).size > 1,
      },
      files: {
        found: walk.found,
        parsed: files.length,
        skipped: skipped.length,
        skippedFiles: skipped,
        excludedDirectories: walk.excludedDirectories,
      },
      imports: coverage,
      sampling: walk.sampling,
      byLanguage,
      routes: {
        omitted: [...conventions.omitted, ...python.omittedRoutes],
        withheld: [...conventions.withheld, ...python.withheldRoutes],
      },
    },
    configs: resolver.configs(),
    symbols: python.symbols,
    pythonProjects: python.projects,
    analysis: {
      directories,
      packages,
      symbols: unifiedSymbols,
      relationships,
      unresolvedReferences,
    },
  };
}

function languageIdForFile(filePath: string): LanguageId {
  return getLanguageAdapter(filePath)?.id ?? "unknown";
}

type SingleLanguageCoverage = NonNullable<Coverage["byLanguage"][LanguageId]>;

function emptyLanguageCoverage(): SingleLanguageCoverage {
  return {
    found: 0,
    parsed: 0,
    skipped: 0,
    imports: { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 },
    external: { package: 0, builtin: 0, "outside-root": 0 },
    unresolvedByReason: {},
  };
}

function languageCoverageFor(
  coverage: Coverage["byLanguage"],
  language: LanguageId,
): SingleLanguageCoverage {
  const existing = coverage[language];
  if (existing) return existing;
  const created = emptyLanguageCoverage();
  coverage[language] = created;
  return created;
}

function initialLanguageCoverage(walk: WalkResult): Coverage["byLanguage"] {
  const coverage: Coverage["byLanguage"] = {};
  for (const candidate of walk.candidates) {
    const language = getLanguageAdapter(candidate.path)?.id;
    if (language) languageCoverageFor(coverage, language).found++;
  }
  for (const skipped of walk.skipped) {
    const language = getLanguageAdapter(skipped.path)?.id;
    if (!language) continue;
    const report = languageCoverageFor(coverage, language);
    report.found++;
    report.skipped++;
  }
  return coverage;
}

function recordLanguageImport(
  coverage: Coverage["byLanguage"],
  language: LanguageId,
  outcome: ImportStatus,
): void {
  const report = languageCoverageFor(coverage, language);
  report.imports.seen++;
  report.imports[outcome.status]++;
  if (outcome.status === "external") {
    report.external[outcome.external]++;
  } else if (outcome.status === "unresolved") {
    report.unresolvedByReason[outcome.reason] = (report.unresolvedByReason[outcome.reason] ?? 0) + 1;
  }
}

// Each project's adapter is asked about its own files, by project-relative
// path, and what it answers is mapped back to repository paths.
function applyAdapters(
  walk: WalkResult,
  parsed: readonly { candidate: { path: string; project: string }; sourceFile: AdapterFile["source"] }[],
  skipped: readonly SkippedFile[],
) {
  const roles = new Map<string, Role>();
  const routes: Route[] = [];
  const omitted: Coverage["routes"]["omitted"] = [];
  const withheld: Coverage["routes"]["withheld"] = [];

  for (const [project, adapter] of walk.adapters) {
    const toRepo = (p: string) => (project === "." ? p : `${project}/${p}`);
    const files: AdapterFile[] = [];
    for (const { candidate, sourceFile } of parsed) {
      if (candidate.project !== project) continue;
      const file = { path: withinProject(project, candidate.path), source: sourceFile };
      files.push(file);
      const role = adapter.roleOf(file);
      if (role) roles.set(candidate.path, role);
    }
    // A declaration file has no runtime code, so it can't hold anything an adapter reads.
    const unparsed = skipped
      .filter((f) => f.reason !== "declaration-file" && walk.projectOf.get(f.path) === project)
      .map((f) => withinProject(project, f.path));

    const report = adapter.routes({ files, unparsed });
    if (report.withheld !== null) {
      withheld.push({ project, reason: report.withheld });
      continue;
    }
    for (const r of report.routes) routes.push({ file: toRepo(r.path), method: r.method, pattern: r.pattern, line: r.line });
    for (const o of report.omitted) omitted.push({ file: toRepo(o.path), line: o.line, reason: o.reason });
  }

  // An array of paths on a decorator can name the same one twice.
  const unique = new Map(routes.map((r) => [`${r.method} ${r.pattern} ${r.file}`, r]));
  return {
    roles,
    routes: [...unique.values()].sort(
      (a, b) => a.pattern.localeCompare(b.pattern) || a.method.localeCompare(b.method) || a.file.localeCompare(b.file),
    ),
    omitted: omitted.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    withheld,
  };
}

function emptyCounts(): StatusCounts {
  return { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 };
}

export type * from "./types.ts";
