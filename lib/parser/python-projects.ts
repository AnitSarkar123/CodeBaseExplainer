import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import type { CandidateFile } from "./walk.ts";
import type { PythonProject } from "./types.ts";

export type PythonProjectConfig = PythonProject & {
  root: string;
  dependencyNames: Set<string>;
};

export type PythonProjectSet = {
  projects: PythonProject[];
  configByFile: Map<string, PythonProjectConfig>;
};

export function readPythonProjects(
  root: string,
  candidates: readonly CandidateFile[],
  pythonParser: Parser,
  tomlParser: Parser,
): PythonProjectSet {
  const directories = new Set<string>(["."]);
  for (const candidate of candidates) {
    let directory = path.posix.dirname(candidate.path);
    while (directory !== ".") {
      directories.add(directory);
      directory = path.posix.dirname(directory);
    }
  }

  const configuredRoots = [...directories]
    .filter((directory) => hasPythonConfig(root, directory))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  const roots = new Set(configuredRoots);
  for (const candidate of candidates) {
    if (!configuredRoots.some((directory) => isWithin(directory, candidate.path))) {
      roots.add(candidate.project);
    }
  }

  const configs = new Map<string, PythonProjectConfig>();
  for (const projectRoot of roots) {
    const pyprojectPath = configPath(root, projectRoot, "pyproject.toml");
    const setupCfgPath = configPath(root, projectRoot, "setup.cfg");
    const setupPyPath = configPath(root, projectRoot, "setup.py");
    const pyproject = readOptional(pyprojectPath);
    const setupCfg = readOptional(setupCfgPath);
    const setupPy = readOptional(setupPyPath);
    const requirements = readRequirements(root, projectRoot);

    const pyprojectData = pyproject
      ? parsePyproject(pyproject, tomlParser)
      : { name: null, dependencies: [], entryPoints: [] };
    const setupCfgData = parseSetupCfg(setupCfg);
    const setupPyData = setupPy
      ? parseSetupPy(setupPy, pythonParser)
      : { name: null, dependencies: [], entryPoints: [] };
    const dependencyNames = new Set(
      [...pyprojectData.dependencies, ...setupCfgData.dependencies, ...setupPyData.dependencies, ...requirements]
        .map(distributionName)
        .filter((name) => name.length > 0),
    );

    configs.set(projectRoot, {
      path: projectRoot,
      root: projectRoot,
      name: pyprojectData.name ?? setupCfgData.name ?? setupPyData.name,
      dependencies: [...dependencyNames].sort(),
      dependencyNames,
      frameworks: [],
      entryPoints: [...new Set([
        ...pyprojectData.entryPoints,
        ...setupCfgData.entryPoints,
        ...setupPyData.entryPoints,
      ])].sort((a, b) => a.localeCompare(b)),
    });
  }

  const configByFile = new Map<string, PythonProjectConfig>();
  for (const candidate of candidates) {
    const matchingRoot = [...configs.keys()]
      .filter((directory) => isWithin(directory, candidate.path))
      .sort((a, b) => b.length - a.length)[0] ?? candidate.project;
    let config = configs.get(matchingRoot);
    if (!config) {
      config = {
        path: matchingRoot,
        root: matchingRoot,
        name: null,
        dependencies: [],
        dependencyNames: new Set(),
        frameworks: [],
        entryPoints: [],
      };
      configs.set(matchingRoot, config);
    }
    configByFile.set(candidate.path, config);
  }

  return {
    projects: [...configs.values()]
      .map(({ path: projectPath, name, dependencies, frameworks, entryPoints }) => ({
        path: projectPath,
        name,
        dependencies,
        frameworks,
        entryPoints,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    configByFile,
  };
}

function hasPythonConfig(root: string, projectRoot: string): boolean {
  return ["pyproject.toml", "setup.cfg", "setup.py", "requirements.txt"].some((name) =>
    isRegularFile(configPath(root, projectRoot, name)),
  );
}

function configPath(root: string, projectRoot: string, name: string): string {
  return path.join(root, projectRoot === "." ? "" : projectRoot, name);
}

function isRegularFile(filePath: string): boolean {
  const stat = lstatSync(filePath, { throwIfNoEntry: false });
  return stat?.isFile() ?? false;
}

function readOptional(filePath: string): string {
  return isRegularFile(filePath) ? readFileSync(filePath, "utf8") : "";
}

function readRequirements(root: string, projectRoot: string): string[] {
  const names = ["requirements.txt", "requirements-dev.txt", "requirements-test.txt"];
  return names.flatMap((fileName) => {
    const filePath = configPath(root, projectRoot, fileName);
    if (!isRegularFile(filePath)) return [];
    return readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+#.*$/, "").trim())
      .filter((line) => line.length > 0 && !line.startsWith("-"))
      .map((line) => line.match(/^[A-Za-z0-9][A-Za-z0-9._-]*/)?.[0] ?? "")
      .filter((name) => name.length > 0);
  });
}

function isWithin(directory: string, filePath: string): boolean {
  return directory === "." || filePath === directory || filePath.startsWith(`${directory}/`);
}

function parsePyproject(
  content: string,
  parser: Parser,
): { name: string | null; dependencies: string[]; entryPoints: string[] } {
  const tree = parser.parse(content);
  if (!tree) throw new Error("Tree-sitter did not return a TOML syntax tree");

  let name: string | null = null;
  const dependencies: string[] = [];
  const entryPoints: string[] = [];
  try {
    for (const table of tree.rootNode.namedChildren) {
      if (table.type !== "table" && table.type !== "table_array_element") continue;
      const tableKey = table.namedChildren[0];
      if (!tableKey) continue;
      const section = tomlKey(tableKey);
      for (const pair of table.namedChildren.slice(1)) {
        if (pair.type !== "pair") continue;
        const keyNode = pair.childForFieldName("key") ?? pair.namedChildren[0];
        const valueNode = pair.childForFieldName("value") ?? pair.namedChildren[1];
        if (!keyNode || !valueNode) continue;
        const key = tomlKey(keyNode);
        const values = tomlStringValues(valueNode);
        if ((section === "project" && key === "name") || (section === "tool.poetry" && key === "name")) {
          name = values[0] ?? null;
        }
        if (
          (section === "project" && key === "dependencies")
          || section === "project.optional-dependencies"
          || section === "tool.poetry.dependencies"
        ) {
          dependencies.push(...(section === "tool.poetry.dependencies"
            ? [key].filter((dependency) => dependency !== "python")
            : values));
        }
        if (
          section === "project.scripts"
          || section === "project.gui-scripts"
          || section === "tool.poetry.scripts"
          || section.startsWith("project.entry-points.")
        ) {
          if (values[0]) entryPoints.push(`${key}=${values[0]}`);
        }
      }
    }
  } finally {
    tree.delete();
  }
  return { name, dependencies, entryPoints };
}

function tomlKey(node: Node): string {
  if (node.type === "dotted_key") return node.namedChildren.map(tomlKeyPart).join(".");
  return tomlKeyPart(node);
}

function tomlKeyPart(node: Node): string {
  const text = node.text;
  return text.startsWith('"') && text.endsWith('"')
    ? decodeQuotedString(text) ?? text.slice(1, -1)
    : text.startsWith("'") && text.endsWith("'")
      ? text.slice(1, -1)
      : text;
}

function tomlStringValues(node: Node): string[] {
  if (node.type === "string") {
    const value = decodeQuotedString(node.text);
    return value === null ? [] : [value];
  }
  return node.namedChildren.flatMap(tomlStringValues);
}

function decodeQuotedString(text: string): string | null {
  if (!text.startsWith('"') || !text.endsWith('"')) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function parseSetupCfg(content: string): {
  name: string | null;
  dependencies: string[];
  entryPoints: string[];
} {
  const sections = new Map<string, Map<string, string>>();
  let section = "";
  let currentKey: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    const sectionMatch = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase();
      currentKey = null;
      if (!sections.has(section)) sections.set(section, new Map());
      continue;
    }
    if (!line.trim() || /^\s*[#;]/.test(line) || !section) continue;
    if (/^\s+/.test(line) && currentKey) {
      const values = sections.get(section)!;
      values.set(currentKey, `${values.get(currentKey) ?? ""}\n${line.trim()}`);
      continue;
    }
    const assignment = /^\s*([^=:#]+?)\s*[=:]\s*(.*)$/.exec(line);
    if (assignment) {
      currentKey = assignment[1].trim().toLowerCase();
      const values = sections.get(section)!;
      values.set(currentKey, [values.get(currentKey), assignment[2].trim()].filter(Boolean).join("\n"));
    } else {
      currentKey = null;
    }
  }

  const metadata = sections.get("metadata");
  const options = sections.get("options");
  const entryPointsSection = sections.get("options.entry_points");
  const scripts = entryPointsSection?.get("console_scripts") ?? "";
  const entryPoints = scripts
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => line.replace(/\s*=\s*/, "="));
  const dependencies = (options?.get("install_requires") ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  return {
    name: metadata?.get("name")?.trim() || null,
    dependencies,
    entryPoints,
  };
}

function parseSetupPy(
  content: string,
  parser: Parser,
): { name: string | null; dependencies: string[]; entryPoints: string[] } {
  const tree = parser.parse(content);
  if (!tree) throw new Error("Tree-sitter did not return a setup.py syntax tree");
  let name: string | null = null;
  const dependencies: string[] = [];
  const entryPoints: string[] = [];
  try {
    for (const call of tree.rootNode.descendantsOfType("call")) {
      const functionNode = call.childForFieldName("function");
      if (!functionNode || functionNode.text.split(".").at(-1) !== "setup") continue;
      const argumentsNode = call.childForFieldName("arguments");
      if (!argumentsNode) continue;
      for (const argument of argumentsNode.namedChildren) {
        if (argument.type !== "keyword_argument") continue;
        const keyNode = argument.childForFieldName("name");
        const valueNode = argument.childForFieldName("value");
        if (!keyNode || !valueNode) continue;
        if (keyNode.text === "name") name = pythonStringValue(valueNode) ?? name;
        if (keyNode.text === "install_requires") dependencies.push(...pythonStringValues(valueNode));
        if (keyNode.text === "entry_points") {
          for (const pair of valueNode.namedChildren) {
            if (pair.type !== "pair") continue;
            const pairKey = pair.childForFieldName("key") ?? pair.namedChildren[0];
            const pairValue = pair.childForFieldName("value") ?? pair.namedChildren[1];
            if (pairKey && pairValue && pythonStringValue(pairKey) === "console_scripts") {
              entryPoints.push(...pythonStringValues(pairValue));
            }
          }
        }
      }
    }
  } finally {
    tree.delete();
  }
  return { name, dependencies, entryPoints };
}

function pythonStringValues(node: Node): string[] {
  if (node.type === "string") {
    const value = pythonStringValue(node);
    return value === null ? [] : [value];
  }
  if (node.type === "list" || node.type === "tuple" || node.type === "set") {
    return node.namedChildren.flatMap(pythonStringValues);
  }
  return [];
}

function pythonStringValue(node: Node): string | null {
  if (node.type !== "string") return null;
  const text = node.text;
  const quoteStart = text.search(/['"]/);
  if (quoteStart < 0) return null;
  const quote = text[quoteStart];
  const quoteSize = text.slice(quoteStart).startsWith(quote.repeat(3)) ? 3 : 1;
  if (!text.endsWith(quote.repeat(quoteSize))) return null;
  const body = text.slice(quoteStart + quoteSize, -quoteSize);
  if (quote === "'") return body.replace(/\\(['\\])/g, "$1");
  try {
    const value: unknown = JSON.parse(`"${body.replace(/"/g, '\\"')}"`);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function distributionName(value: string): string {
  return value.trim().match(/^[A-Za-z0-9][A-Za-z0-9._-]*/)?.[0]
    .toLowerCase()
    .replace(/[-_.]+/g, "-") ?? "";
}
