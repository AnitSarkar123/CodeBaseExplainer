import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { CandidateFile } from "./walk.ts";
import type {
  Edge,
  ImportStatus,
  PythonProject,
  PythonSymbol,
  Route,
  WithheldRoutes,
} from "./types.ts";

export type PythonImport = {
  specifier: string;
  line: number;
  kind: "import" | "from-import";
  typeOnly: boolean;
  aliases: string[];
};

export type PythonParseResult = {
  edges: Edge[];
  routes: Route[];
  omittedRoutes: { file: string; line: number; reason: string }[];
  withheldRoutes: WithheldRoutes[];
  symbols: PythonSymbol[];
  projects: PythonProject[];
  coverage: {
    seen: number;
    internal: number;
    external: number;
    package: number;
    builtin: number;
    unresolved: number;
    unresolvedByReason: Record<string, number>;
    unresolvedReferences: {
      from: string;
      specifier: string;
      line: number;
      reason: "ambiguous-module";
      detail: string;
    }[];
    externalReferences: {
      from: string;
      specifier: string;
      line: number;
      kind: "builtin" | "package";
    }[];
  };
};

const STDLIB = new Set([
  "abc", "argparse", "array", "asyncio", "base64", "collections", "concurrent", "contextlib",
  "copy", "csv", "dataclasses", "datetime", "decimal", "difflib", "enum", "functools",
  "glob", "hashlib", "heapq", "http", "importlib", "inspect", "io", "itertools", "json",
  "logging", "math", "multiprocessing", "operator", "os", "pathlib", "pickle", "platform",
  "queue", "random", "re", "secrets", "socket", "sqlite3", "statistics", "string",
  "struct", "subprocess", "sys", "tempfile", "threading", "time", "traceback", "typing",
  "urllib", "uuid", "warnings", "weakref", "xml",
]);

const SCIENTIFIC_IMPORTS = new Set([
  "numpy", "scipy", "pandas", "sklearn", "scikit_learn", "torch", "tensorflow", "keras",
  "jax", "jaxlib", "matplotlib", "seaborn", "xgboost", "lightgbm", "cv2", "PIL",
]);

export function isPythonFile(filePath: string): boolean {
  return filePath.endsWith(".py") || filePath.endsWith(".pyi");
}

export function parsePythonSelection(
  root: string,
  candidates: readonly CandidateFile[],
): PythonParseResult {
  const pythonCandidates = candidates.filter((candidate) => isPythonFile(candidate.path));
  const moduleIndex = buildModuleIndex(pythonCandidates);
  const edges: Edge[] = [];
  const routes: Route[] = [];
  const omittedRoutes: { file: string; line: number; reason: string }[] = [];
  const withheldRoutes: WithheldRoutes[] = [];
  const symbols: PythonSymbol[] = [];
  const unresolvedByReason: Record<string, number> = {};
  let seen = 0;
  let internal = 0;
  let external = 0;
  let packageCount = 0;
  let builtinCount = 0;
  let unresolved = 0;
  const unresolvedReferences: PythonParseResult["coverage"]["unresolvedReferences"] = [];
  const externalReferences: PythonParseResult["coverage"]["externalReferences"] = [];

  for (const candidate of pythonCandidates) {
    const lines = candidate.content.split(/\r?\n/);
    const imports = extractPythonImports(lines);
    symbols.push(...extractPythonSymbols(candidate, lines));

    for (const found of imports) {
      seen++;
      const outcome = resolvePythonImport(root, candidate.path, found, moduleIndex);
      if (outcome.status === "internal") {
        internal++;
        edges.push({
          source: candidate.path,
          target: outcome.target,
          kind: "import",
          typeOnly: found.typeOnly,
          specifier: found.specifier,
          line: found.line,
        });
      } else if (outcome.status === "external") {
        external++;
        externalReferences.push({
          from: candidate.path,
          specifier: found.specifier,
          line: found.line,
          kind: outcome.external === "builtin" ? "builtin" : "package",
        });
        if (outcome.external === "builtin") builtinCount++;
        else packageCount++;
      } else if (outcome.status === "unresolved") {
        unresolved++;
        unresolvedByReason[outcome.reason] = (unresolvedByReason[outcome.reason] ?? 0) + 1;
        unresolvedReferences.push({
          from: candidate.path,
          specifier: found.specifier,
          line: found.line,
          reason: "ambiguous-module",
          detail: outcome.detail,
        });
      }
    }

    const routesForFile = extractPythonRoutes(candidate.path, lines);
    routes.push(...routesForFile.routes);
    omittedRoutes.push(...routesForFile.omitted);
  }

  const frameworks = detectPythonFrameworks(pythonCandidates);
  for (const framework of frameworks) {
    if (framework.name === "Django") {
      withheldRoutes.push({
        project: framework.project,
        reason: "Django URL patterns and view methods require static URL configuration and may dispatch at runtime",
      });
    }
  }

  const projects = detectPythonProjects(root, pythonCandidates);
  for (const project of projects) {
    const matching = frameworks.find((framework) => framework.project === project.path);
    if (matching) project.frameworks = [...new Set([...project.frameworks, matching.name])];
  }

  if (pythonCandidates.length === 0) {
    return {
      edges, routes, omittedRoutes, withheldRoutes, symbols, projects,
      coverage: { seen, internal, external, package: packageCount, builtin: builtinCount, unresolved, unresolvedByReason, unresolvedReferences, externalReferences },
    };
  }

  return {
    edges,
    routes,
    omittedRoutes,
    withheldRoutes,
    symbols,
    projects,
    coverage: { seen, internal, external, package: packageCount, builtin: builtinCount, unresolved, unresolvedByReason, unresolvedReferences, externalReferences },
  };
}

function buildModuleIndex(candidates: readonly CandidateFile[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const candidate of candidates) {
    const names = pythonModuleNames(candidate.path);
    for (const name of names) {
      const existing = index.get(name) ?? [];
      existing.push(candidate.path);
      index.set(name, [...new Set(existing)]);
    }
  }
  return index;
}

function pythonModuleNames(filePath: string): string[] {
  let normalized = filePath.replace(/\\/g, "/");
  normalized = normalized.replace(/\.pyi$/, "").replace(/\.py$/, "");
  const parts = normalized.split("/");
  if (parts[parts.length - 1] === "__init__") parts.pop();
  const names = [parts.join(".")];
  const srcIndex = parts.indexOf("src");
  if (srcIndex >= 0) names.push(parts.slice(srcIndex + 1).join("."));
  return names.filter((name) => name.length > 0);
}

function extractPythonImports(lines: readonly string[]): PythonImport[] {
  const imports: PythonImport[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const stripped = line.replace(/\s+#.*$/, "").trim();
    if (!stripped || stripped.startsWith("#")) continue;

    const importMatch = /^import\s+(.+)$/.exec(stripped);
    if (importMatch) {
      for (const item of importMatch[1].split(",")) {
        const cleaned = item.trim();
        if (!cleaned) continue;
        const [name, alias] = cleaned.split(/\s+as\s+/);
        imports.push({
          specifier: name?.trim() ?? cleaned,
          line: i + 1,
          kind: "import",
          typeOnly: false,
          aliases: alias ? [alias.trim()] : [],
        });
      }
      continue;
    }

    const fromMatch = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(stripped);
    if (fromMatch) {
      const names = fromMatch[2].split(",").map((name) => name.trim().replace(/\s+as\s+.*/, ""));
      imports.push({
        specifier: fromMatch[1],
        line: i + 1,
        kind: "from-import",
        typeOnly: false,
        aliases: names.filter((name) => name.length > 0),
      });
      continue;
    }

    if (/\b(import_module|__import__)\s*\(/.test(stripped)) {
      imports.push({
        specifier: "dynamic:" + stripped,
        line: i + 1,
        kind: "import",
        typeOnly: false,
        aliases: [],
      });
    }
  }
  return imports;
}

function resolvePythonImport(
  root: string,
  fromFile: string,
  found: PythonImport,
  index: Map<string, string[]>,
): ImportStatus {
  if (found.specifier.startsWith("dynamic:")) {
    return { status: "unresolved", reason: "ambiguous-module", detail: "dynamic Python import cannot be resolved statically" };
  }

  if (found.specifier.startsWith(".")) {
    const level = found.specifier.match(/^(\.+)/)?.[1].length ?? 1;
    const remainder = found.specifier.slice(level);
    const fromParts = pythonModuleNames(fromFile);
    const fromName = fromParts.find((name) => name.length > 0) ?? "";
    const packageParts = fromName.split(".");
    if (!fromFile.endsWith("/__init__.py") && !fromFile.endsWith("\\__init__.py")) {
      packageParts.pop();
    }
    for (let i = 1; i < level; i++) packageParts.pop();
    const base = [...packageParts, ...remainder.split(".").filter(Boolean)].join(".");
    return resolvePythonModule(root, base, found.specifier, index);
  }

  const top = found.specifier.split(".")[0] ?? found.specifier;
  if (STDLIB.has(top)) return { status: "external", external: "builtin" };
  if (SCIENTIFIC_IMPORTS.has(top)) return { status: "external", external: "package" };
  return resolvePythonModule(root, found.specifier, found.specifier, index);
}

function resolvePythonModule(
  root: string,
  moduleName: string,
  original: string,
  index: Map<string, string[]>,
): ImportStatus {
  const exact = index.get(moduleName);
  if (exact?.length === 1) return { status: "internal", target: exact[0] };
  if (exact && exact.length > 1) {
    return { status: "unresolved", reason: "ambiguous-module", detail: `${original} resolves to multiple repository modules` };
  }

  let prefix = moduleName;
  while (prefix.includes(".")) {
    prefix = prefix.slice(0, prefix.lastIndexOf("."));
    const packageMatch = index.get(prefix);
    if (packageMatch?.length === 1) return { status: "internal", target: packageMatch[0] };
  }

  if (moduleName.includes(".")) return { status: "external", external: "package" };
  return { status: "external", external: "package" };
}

function extractPythonSymbols(candidate: CandidateFile, lines: readonly string[]): PythonSymbol[] {
  const symbols: PythonSymbol[] = [];
  const allNames = readAllNames(lines);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const indent = line.length - line.trimStart().length;
    const decorators = indent === 0 ? decoratorsBefore(lines, i) : [];

    const classMatch = /^class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?\s*:/.exec(line.trim());
    if (classMatch) {
      symbols.push({
        name: classMatch[1],
        kind: "class",
        file: candidate.path,
        line: i + 1,
        endLine: endLineAt(lines, i, indent),
        decorators,
        bases: classMatch[2]
          ? classMatch[2].split(",").map((base) => base.trim()).filter((base) => base.length > 0)
          : [],
        annotations: [],
      });
      continue;
    }

    const functionMatch = /^(\s*)(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*([^:]+))?\s*:/.exec(line);
    if (functionMatch) {
      const functionIndent = functionMatch[1].length;
      const annotations = extractAnnotations(functionMatch[4] + (functionMatch[5] ? `:${functionMatch[5]}` : ""));
      symbols.push({
        name: functionMatch[3],
        kind: functionIndent > 0 ? "method" : (functionMatch[2] ? "async-function" : "function"),
        file: candidate.path,
        line: i + 1,
        endLine: endLineAt(lines, i, functionIndent),
        decorators: decoratorsBefore(lines, i),
        bases: [],
        annotations,
      });
      continue;
    }

    if (indent === 0) {
      const assignment = /^([A-Za-z_]\w*)\s*(?::\s*([^=]+))?\s*=/.exec(line.trim());
      if (assignment && !assignment[1].startsWith("_")) {
        symbols.push({
          name: assignment[1],
          kind: "variable",
          file: candidate.path,
          line: i + 1,
          endLine: i + 1,
          decorators: [],
          bases: [],
          annotations: assignment[2] ? [assignment[2].trim()] : [],
        });
      }
    }
  }

  if (candidate.path.endsWith("__init__.py")) {
    symbols.push({
      name: packageNameForFile(candidate.path),
      kind: "package",
      file: candidate.path,
      line: 1,
      endLine: lines.length,
      decorators: [],
      bases: [],
      annotations: allNames,
    });
  }

  if (allNames.length > 0) {
    for (const name of allNames) {
      if (!symbols.some((symbol) => symbol.name === name)) {
        symbols.push({
          name,
          kind: "variable",
          file: candidate.path,
          line: 1,
          endLine: lines.length,
          decorators: [],
          bases: [],
          annotations: ["__all__"],
        });
      }
    }
  }
  return symbols.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
}

function decoratorsBefore(lines: readonly string[], functionIndex: number): string[] {
  const decorators: string[] = [];
  for (let i = functionIndex - 1; i >= 0; i--) {
    const text = (lines[i] ?? "").trim();
    if (text.startsWith("@")) decorators.unshift(text);
    else if (text.length > 0) break;
  }
  return decorators;
}

function endLineAt(lines: readonly string[], start: number, indent: number): number {
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    const nextIndent = line.length - line.trimStart().length;
    if (nextIndent <= indent) return i;
  }
  return lines.length;
}

function extractAnnotations(text: string): string[] {
  const annotations: string[] = [];
  for (const part of text.split(",")) {
    const annotation = part.trim().match(/:\s*(.+)$/)?.[1];
    if (annotation) annotations.push(annotation);
    if (part.includes("->")) annotations.push(part.slice(part.indexOf("->") + 2).trim());
  }
  return [...new Set(annotations)];
}

function readAllNames(lines: readonly string[]): string[] {
  for (const line of lines) {
    const match = /^__all__\s*=\s*\[(.*)\]$/.exec(line.trim());
    if (!match) continue;
    return [...match[1].matchAll(/["']([^"']+)["']/g)].map((found) => found[1]);
  }
  return [];
}

function packageNameForFile(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/?__init__\.py$/, "");
  const parts = normalized.split("/");
  const srcIndex = parts.indexOf("src");
  return (srcIndex >= 0 ? parts.slice(srcIndex + 1) : parts).join(".") || ".";
}

function extractPythonRoutes(
  filePath: string,
  lines: readonly string[],
): { routes: Route[]; omitted: { file: string; line: number; reason: string }[] } {
  const routes: Route[] = [];
  const omitted: { file: string; line: number; reason: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    const match = /@(app|router|bp)\.(get|post|put|patch|delete)\s*\(\s*["']([^"']+)["']/.exec(line);
    if (match) {
      routes.push({
        file: filePath,
        method: match[2].toUpperCase(),
        pattern: normalizeRoutePattern(match[3]),
        line: i + 1,
      });
      continue;
    }
    const flaskMatch = /@(app|bp)\.route\s*\(\s*["']([^"']+)["']/i.exec(line);
    if (flaskMatch) {
      routes.push({
        file: filePath,
        method: "GET",
        pattern: normalizeRoutePattern(flaskMatch[2]),
        line: i + 1,
      });
      continue;
    }
  }
  return { routes, omitted };
}

function normalizeRoutePattern(pattern: string): string {
  if (!pattern.startsWith("/")) return `/${pattern}`;
  return pattern;
}

function projectPathForFile(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/");
  const srcIndex = parts.indexOf("src");
  if (srcIndex >= 0) return srcIndex > 0 ? parts.slice(0, srcIndex).join("/") : ".";
  return parts.length > 1 ? parts.slice(0, -1).join("/") : ".";
}

function detectPythonFrameworks(
  candidates: readonly CandidateFile[],
): { name: string; project: string }[] {
  const detected = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const project = projectPathForFile(candidate.path);
    const names = detected.get(project) ?? new Set<string>();
    const text = candidate.content;
    if (/\b(?:from\s+fastapi\b|import\s+fastapi\b)/.test(text)) names.add("FastAPI");
    if (/\b(?:from\s+flask\b|import\s+flask\b)/.test(text)) names.add("Flask");
    if (/\b(?:from\s+django\b|import\s+django\b)/.test(text) || /\burlpatterns\s*=/.test(text)) names.add("Django");
    if (/\b(?:from\s+torch\b|import\s+torch\b)/.test(text)) names.add("PyTorch");
    if (/\b(?:from\s+numpy\b|import\s+numpy\b)/.test(text)) names.add("NumPy");
    if (/\b(?:from\s+sklearn\b|import\s+sklearn\b|from\s+scikit_learn\b)/.test(text)) names.add("scikit-learn");
    detected.set(project, names);
  }
  const result: { name: string; project: string }[] = [];
  for (const [project, names] of detected) {
    for (const name of names) result.push({ name, project });
  }
  return result;
}

function detectPythonProjects(
  root: string,
  candidates: readonly CandidateFile[],
): PythonProject[] {
  const dirs = new Set<string>(["."]);
  for (const candidate of candidates) {
    dirs.add(projectPathForFile(candidate.path));
  }

  const projects: PythonProject[] = [];
  for (const relativeDir of dirs) {
    const absoluteDir = relativeDir === "." ? root : path.join(root, relativeDir);
    const configNames = ["pyproject.toml", "setup.cfg", "setup.py"];
    const hasConfig = configNames.some((name) => existsSync(path.join(absoluteDir, name)));
    if (!hasConfig && relativeDir !== ".") continue;

    const entryPoints: string[] = [];
    const pyproject = readOptional(path.join(absoluteDir, "pyproject.toml"));
    const setupCfg = readOptional(path.join(absoluteDir, "setup.cfg"));
    const setupPy = readOptional(path.join(absoluteDir, "setup.py"));
    entryPoints.push(...readPyprojectEntryPoints(pyproject));
    entryPoints.push(...readSetupCfgEntryPoints(setupCfg));
    entryPoints.push(...readSetupPyEntryPoints(setupPy));

    projects.push({
      path: relativeDir,
      frameworks: [],
      entryPoints: [...new Set(entryPoints)].sort((a, b) => a.localeCompare(b)),
    });
  }
  return projects.sort((a, b) => a.path.localeCompare(b.path));
}

function readOptional(filePath: string): string {
  if (!existsSync(filePath)) return "";
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function readPyprojectEntryPoints(content: string): string[] {
  if (!content) return [];
  const inScripts = /\[project\.scripts\]([\s\S]*?)(?=\n\[|$)/.exec(content)?.[1] ?? "";
  return [...inScripts.matchAll(/^\s*([A-Za-z0-9._-]+)\s*=\s*["']([^"']+)["']/gm)]
    .map((match) => `${match[1]}=${match[2]}`);
}

function readSetupCfgEntryPoints(content: string): string[] {
  if (!content) return [];
  const inScripts = /\[options\.entry_points\]([\s\S]*?)(?=\n\[|$)/.exec(content)?.[1] ?? "";
  const console = /console_scripts\s*=\s*([\s\S]*?)(?=\n\S|\n\[|$)/.exec(inScripts)?.[1] ?? "";
  return [...console.matchAll(/^\s*([A-Za-z0-9._-]+)\s*=\s*(.+)$/gm)]
    .map((match) => `${match[1]}=${match[2].trim()}`);
}

function readSetupPyEntryPoints(content: string): string[] {
  if (!content) return [];
  const block = /entry_points\s*=\s*\{([\s\S]*?)\}/.exec(content)?.[1] ?? "";
  const console = /["']console_scripts["']\s*:\s*\[([\s\S]*?)\]/.exec(block)?.[1] ?? "";
  return [...console.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]);
}
