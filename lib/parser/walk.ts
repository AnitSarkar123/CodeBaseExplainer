import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fallbackAdapter } from "./adapters/fallback.ts";
import { selectAdapter, type FrameworkAdapter } from "./adapters/index.ts";
import type { ExcludedDirectory, Project, SamplingReport, SkippedFile } from "./types.ts";

export const CODE_EXTENSIONS = [
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".pyi", ".go", ".rs", ".java", ".c", ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx",
];
const DECLARATION = /\.d\.(ts|mts|cts)$|\.d\.[^/.]+\.ts$/;

// Generated bundles and vendored blobs run past this; hand-written modules don't.
// A file over it is skipped and counted, never partially read.
export const MAX_FILE_BYTES = 1024 * 1024;

export type CandidateFile = {
  path: string;
  absolutePath: string;
  module: string;
  content: string;
  bytes: number;
  lines: number;
  hash: string;
  reachedBy: string | null;
  /** Path of the project the file belongs to. */
  project: string;
};

export type WalkOptions = {
  mode?: string;
  maxFiles?: number;
  maxCandidateBytes?: number;
  maxFileBytes?: number;
  excludedDirs?: readonly string[];
};

export type WalkResult = {
  candidates: CandidateFile[];
  skipped: SkippedFile[];
  excludedDirectories: ExcludedDirectory[];
  /** Every code file seen, parsed or skipped. */
  found: number;
  /** Package names declared by package.json files inside the repository. */
  workspacePackages: Set<string>;
  projects: Project[];
  /** Each project's adapter, by project path. */
  adapters: Map<string, FrameworkAdapter>;
  /** The project of every file found, parsed or skipped. */
  projectOf: Map<string, string>;
  ingestion: {
    languages: Record<string, number>;
    generatedFiles: number;
    binaryFiles: number;
    monorepo: boolean;
  };
  sampling: SamplingReport;
};

type CurrentProject = { path: string; adapter: FrameworkAdapter };

// Paths handed to an adapter are relative to its project.
export function withinProject(project: string, relativePath: string): string {
  return project === "." ? relativePath : relativePath.slice(project.length + 1);
}

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

export function isCodeFile(p: string): boolean {
  return CODE_EXTENSIONS.includes(path.extname(p));
}

export function isDeclarationFile(p: string): boolean {
  return DECLARATION.test(p);
}

// The module is the containing folder: the finest grouping that is a fact
// about the repository rather than a judgement about it.
export function moduleOf(relativePath: string): string {
  const dir = path.posix.dirname(relativePath);
  return dir === "" ? "." : dir;
}

function countLines(content: string): number {
  if (content.length === 0) return 0;
  const breaks = content.split("\n").length;
  return content.endsWith("\n") ? breaks - 1 : breaks;
}

function genericExclusion(name: string): string | null {
  if (name === "node_modules") return "dependency directory";
  if (name.startsWith(".")) return "dot-directory";
  return null;
}

export function walkRepository(root: string, options: WalkOptions = {}): WalkResult {
  let packageManifestCount = 0;
  const maxFiles = options.maxFiles ?? Number.POSITIVE_INFINITY;
  const maxCandidateBytes = options.maxCandidateBytes ?? Number.POSITIVE_INFINITY;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const excludedDirs = new Set((options.excludedDirs ?? []).map((name) => name.toLowerCase()));
  const result: WalkResult = {
    candidates: [],
    skipped: [],
    excludedDirectories: [],
    found: 0,
    workspacePackages: new Set(),
    projects: [],
    adapters: new Map(),
    projectOf: new Map(),
    ingestion: {
      languages: {},
      generatedFiles: 0,
      binaryFiles: 0,
      monorepo: false,
    },
    sampling: {
      mode: options.mode ?? "standard",
      limitFiles: Number.isFinite(maxFiles) ? maxFiles : 0,
      limitBytes: Number.isFinite(maxCandidateBytes) ? maxCandidateBytes : 0,
      complete: true,
      omittedFiles: 0,
      candidateBytes: 0,
    },
  };

  const within = (project: CurrentProject, relativePath: string) => withinProject(project.path, relativePath);

  const visit = (absoluteDir: string, parent: CurrentProject | null): void => {
    const entries = readdirSync(absoluteDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    // The root is always a project. Below it, a package.json starts one only
    // when a framework is detected there; otherwise the folder stays in its
    // parent's project and keeps its conventions.
    let project = parent;
    const manifest = entries.find((entry) => entry.isFile() && entry.name === "package.json");
    const pythonManifest = entries.find((entry) =>
      entry.isFile() && (
        entry.name === "pyproject.toml" ||
        entry.name === "setup.cfg" ||
        entry.name === "setup.py"
      ),
    );
    if (!parent || manifest || pythonManifest) {
      const pkg = manifest ? readPackage(path.join(absoluteDir, manifest.name)) : null;
      if (manifest) packageManifestCount++;
      if (pythonManifest) packageManifestCount++;
      if (pkg?.name) result.workspacePackages.add(pkg.name);
      const adapter = selectAdapter({ dir: absoluteDir, dependencies: pkg?.dependencies ?? new Set() });
      if (!parent || adapter !== fallbackAdapter) {
        project = { path: toPosix(path.relative(root, absoluteDir)) || ".", adapter };
        result.projects.push({ path: project.path, adapter: adapter.name });
        result.adapters.set(project.path, adapter);
      }
    }
    if (!project) throw new Error(`No project for ${absoluteDir}`);

    for (const entry of entries) {
      const absolutePath = path.join(absoluteDir, entry.name);
      const relativePath = toPosix(path.relative(root, absolutePath));

      if (entry.isDirectory()) {
        const modeExcluded = excludedDirs.has(entry.name.toLowerCase());
        const reason = modeExcluded
          ? "excluded in large-repository mode"
          : genericExclusion(entry.name) ?? project.adapter.excludeDirectory(within(project, relativePath));
        if (reason) {
          result.excludedDirectories.push({ path: relativePath, reason });
          continue;
        }
        visit(absolutePath, project);
        continue;
      }

      if (entry.isSymbolicLink()) {
        // Following links can leave the repository or loop; neither is walked.
        const target = safeStat(absolutePath);
        if (target === "directory") {
          result.excludedDirectories.push({ path: relativePath, reason: "symbolic link" });
        } else if (isCodeFile(entry.name)) {
          result.found++;
          result.projectOf.set(relativePath, project.path);
          result.skipped.push({ path: relativePath, reason: "symlink", detail: "symbolic link not followed" });
        }
        continue;
      }

      if (!entry.isFile() || !isCodeFile(entry.name)) continue;
      result.found++;
      result.projectOf.set(relativePath, project.path);
      const language = languageFor(entry.name);
      if (language) result.ingestion.languages[language] = (result.ingestion.languages[language] ?? 0) + 1;

      if (isGeneratedFile(relativePath)) {
        result.ingestion.generatedFiles++;
        result.skipped.push({ path: relativePath, reason: "generated", detail: "generated or vendored file excluded" });
        continue;
      }

      if (isDeclarationFile(entry.name)) {
        result.skipped.push({ path: relativePath, reason: "declaration-file", detail: "types only, no runtime imports" });
        continue;
      }

      if (result.candidates.length >= maxFiles || result.sampling.candidateBytes >= maxCandidateBytes) {
        result.sampling.omittedFiles++;
        result.sampling.complete = false;
        continue;
      }
      const candidate = readCandidate(absolutePath, relativePath, project.path, project.adapter.reachedBy(within(project, relativePath)), maxFileBytes);
      if ("reason" in candidate) {
        if (candidate.reason === "binary") result.ingestion.binaryFiles++;
        result.skipped.push(candidate);
      } else {
        result.sampling.candidateBytes += candidate.bytes;
        result.candidates.push(candidate);
      }
    }
  };

  visit(root, null);
  result.ingestion.monorepo = packageManifestCount > 1
    || result.projects.filter((project) => project.path !== ".").length > 1;
  return result;
}

function languageFor(fileName: string): string | null {
  const extension = path.extname(fileName).toLowerCase();
  if ([`.ts`, `.tsx`, `.mts`, `.cts`].includes(extension)) return "TypeScript";
  if ([`.js`, `.jsx`, `.mjs`, `.cjs`].includes(extension)) return "JavaScript";
  if ([`.py`, `.pyi`].includes(extension)) return "Python";
  if (extension === ".go") return "Go";
  if (extension === ".rs") return "Rust";
  if (extension === ".java") return "Java";
  if ([".c", ".h"].includes(extension)) return "C";
  if ([".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"].includes(extension)) return "C++";
  return null;
}

function isGeneratedFile(relativePath: string): boolean {
  const normalized = relativePath.toLowerCase();
  return normalized.includes("/dist/")
    || normalized.includes("/build/")
    || normalized.includes("/coverage/")
    || normalized.includes("/.next/")
    || normalized.includes("/vendor/")
    || normalized.includes("/generated/")
    || /(^|\/)[^/]+\.(min\.(js|css)|bundle\.js)$/.test(normalized);
}

function safeStat(absolutePath: string): "directory" | "file" | "missing" {
  const stat = statSync(absolutePath, { throwIfNoEntry: false });
  if (!stat) return "missing";
  return stat.isDirectory() ? "directory" : "file";
}

function readPackage(absolutePath: string): { name: string | null; dependencies: Set<string> } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absolutePath, "utf8"));
  } catch {
    // An unreadable package.json declares nothing; it isn't a code file, so it isn't counted.
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const dependencies = new Set<string>();
  for (const field of ["dependencies", "devDependencies"]) {
    const block: unknown = field in parsed ? Reflect.get(parsed, field) : undefined;
    if (typeof block === "object" && block !== null) for (const name of Object.keys(block)) dependencies.add(name);
  }
  const name = "name" in parsed && typeof parsed.name === "string" ? parsed.name : null;
  return { name, dependencies };
}

function readCandidate(
  absolutePath: string,
  relativePath: string,
  project: string,
  reachedBy: string | null,
  maxFileBytes: number = MAX_FILE_BYTES,
): CandidateFile | SkippedFile {
  let buffer: Buffer;
  try {
    buffer = readFileSync(absolutePath);
  } catch (error) {
    return { path: relativePath, reason: "unreadable", detail: error instanceof Error ? error.message : String(error) };
  }
  if (buffer.byteLength > maxFileBytes) {
    return {
      path: relativePath,
      reason: "too-large",
      detail: `${buffer.byteLength} bytes, limit ${maxFileBytes}`,
    };
  }
  if (buffer.includes(0)) {
    return { path: relativePath, reason: "binary", detail: "contains NUL bytes" };
  }
  const content = buffer.toString("utf8");
  return {
    path: relativePath,
    absolutePath,
    module: moduleOf(relativePath),
    content,
    bytes: buffer.byteLength,
    lines: countLines(content),
    hash: createHash("sha256").update(buffer).digest("hex"),
    reachedBy,
    project,
  };
}
