import type { Db } from "../agent/context.ts";
import { fetchFileAt } from "../pipeline/github.ts";
import { sourceAtCommit } from "../retrieval/source.ts";
import { loadStructure } from "../wiki/evidence.ts";

// Contribution learning mode data. Everything here is read from the analysed
// repository at its analysed commit (docs, scripts, test layout, import
// structure) or from the real GitHub API. Practice tasks are authored
// suggestions and are always labelled as such — never presented as real issues.

const DOC_PATTERN = /^(README|CONTRIBUTING|CODE_OF_CONDUCT|GOVERNANCE|SECURITY|ARCHITECTURE|SUPPORT)(\.[a-z]+)?$|^\.github\/(CONTRIBUTING|ISSUE_TEMPLATE\/[^/]+|PULL_REQUEST_TEMPLATE)/i;
const EXCERPT_CHARS = 1400;

export type ContributionDocument = { path: string; title: string; excerpt: string };

export type ContributionIssue = {
  number: number;
  title: string;
  url: string;
  labels: string[];
  comments: number;
  updatedAt: string;
  goodFirstIssue: boolean;
};

export type ContributionTask = {
  title: string;
  description: string;
  files: string[];
  realIssue: false;
};

export type ContributionData = {
  repository: { owner: string; name: string; commitSha: string; url: string };
  documents: ContributionDocument[];
  navigation: Array<{ path: string; why: string }>;
  localDev: Array<{ label: string; command: string; source: string }>;
  testing: { files: string[]; frameworks: string[]; notes: string[] };
  extensionPoints: Array<{ path: string; fanIn: number; symbols: string[] }>;
  issues: ContributionIssue[];
  issuesNote: string;
  practiceTasks: ContributionTask[];
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function titleFor(path: string): string {
  const name = basename(path).replace(/\.[a-z]+$/i, "").replace(/[-_]/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function excerpt(body: string): string {
  const flat = body.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat;
}

export type CollectOptions = {
  fetchImpl?: FetchLike;
  token?: string | null;
};

export async function collectContributionData(db: Db, analysisId: string, options: CollectOptions = {}): Promise<ContributionData> {
  const structure = await loadStructure(db, analysisId);
  const files = structure.files.map((file) => file.path);
  const fileSet = new Set(files);
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.token ?? process.env.GITHUB_TOKEN ?? null;
  const { owner, name } = structure.repository;
  const url = `https://github.com/${owner}/${name}`;

  // 1. Documentation (README, CONTRIBUTING, templates…) — real file contents.
  // The parser indexes code files, so well-known doc names are also fetched
  // directly from the analysed commit when they are not in the file list.
  const docCandidates = [
    ...new Set([
      ...files.filter((path) => DOC_PATTERN.test(path)),
      "README.md",
      "README.rst",
      "CONTRIBUTING.md",
      "docs/CONTRIBUTING.md",
      ".github/CONTRIBUTING.md",
    ]),
  ];
  const documents: ContributionDocument[] = [];
  for (const path of docCandidates) {
    if (documents.length >= 5) break;
    const text = await readRepositoryFile(db, analysisId, structure.repository, structure.commitSha, path, true);
    if (text !== null) documents.push({ path, title: titleFor(path), excerpt: excerpt(text) });
  }

  // 2. Local development commands from real manifest files.
  const localDev: Array<{ label: string; command: string; source: string }> = [];
  if (files.includes("package.json")) {
    const manifest = await readRepositoryFile(db, analysisId, structure.repository, structure.commitSha, "package.json");
    if (manifest) {
      try {
        const parsed = JSON.parse(manifest) as { scripts?: Record<string, unknown> };
        for (const [script, command] of Object.entries(parsed.scripts ?? {}).slice(0, 8)) {
          if (typeof command === "string") localDev.push({ label: script, command: `npm run ${script}`, source: "package.json" });
        }
      } catch {
        // Malformed manifest: the absence of parsed commands is reported, not guessed.
      }
    }
  }
  if (fileSet.has("Makefile")) {
    const makefile = await readRepositoryFile(db, analysisId, structure.repository, structure.commitSha, "Makefile");
    for (const line of (makefile ?? "").split("\n")) {
      const match = /^([a-zA-Z][a-zA-Z0-9_-]*):/.exec(line);
      if (match && match[1] !== ".PHONY") {
        localDev.push({ label: match[1], command: `make ${match[1]}`, source: "Makefile" });
        if (localDev.length >= 14) break;
      }
    }
  }
  if (fileSet.has("docker-compose.yml") || fileSet.has("docker-compose.yaml") || fileSet.has("compose.yaml")) {
    localDev.push({ label: "docker compose", command: "docker compose up", source: "docker-compose" });
  }
  {
    const pyproject = await readRepositoryFile(db, analysisId, structure.repository, structure.commitSha, "pyproject.toml", true);
    if (pyproject !== null) {
      const newline = String.fromCharCode(10);
      let inScripts = false;
      for (const rawLine of pyproject.split(newline)) {
        const line = rawLine.trim();
        if (line.startsWith("[")) {
          inScripts = line === "[project.scripts]" || line === "[tool.poetry.scripts]";
          continue;
        }
        if (!inScripts || line === "" || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const name = line.slice(0, eq).trim();
        if (localDev.length < 14 && (name.length === 0 ? false : [...name].every((ch) => /[A-Za-z0-9_-]/.test(ch)))) {
          localDev.push({ label: name, command: name, source: "pyproject.toml" });
        }
      }
    }
  }

  // 3. Testing conventions from the real layout.
  const testFiles = files.filter((path) => /(^|\/)(tests?|__tests__|spec)\/|(_test|\.test|\.spec)\.[a-z]+$/i.test(path));
  const frameworks = new Set<string>();
  if (testFiles.some((path) => path.endsWith(".py"))) frameworks.add("pytest");
  if (files.some((path) => path.endsWith("package.json"))) {
    if (testFiles.some((path) => /\.(test|spec)\.[jt]sx?$/.test(path))) frameworks.add("JavaScript test runner (jest / vitest)");
  }
  if (testFiles.some((path) => path.endsWith("_test.go"))) frameworks.add("go test");
  if (testFiles.some((path) => path.endsWith(".rs"))) frameworks.add("cargo test");
  const testNotes: string[] = [];
  if (testFiles.length === 0) testNotes.push("No test files were found in the parsed structure.");
  else testNotes.push(`${testFiles.length} test file${testFiles.length === 1 ? "" : "s"} in the parsed structure; look at the nearest test file before adding a new one.`);

  // 4. Extension points: the most-imported files and their symbols.
  const symbolsByFile = new Map<string, string[]>();
  for (const symbol of structure.symbols) {
    const list = symbolsByFile.get(symbol.file) ?? [];
    if (list.length < 6 && !list.includes(symbol.name)) list.push(symbol.name);
    symbolsByFile.set(symbol.file, list);
  }
  const extensionPoints = [...structure.files]
    .filter((file) => file.fanIn > 0)
    .sort((a, b) => b.fanIn - a.fanIn || a.path.localeCompare(b.path))
    .slice(0, 8)
    .map((file) => ({ path: file.path, fanIn: file.fanIn, symbols: symbolsByFile.get(file.path) ?? [] }));

  // 5. Navigation: where execution starts and where the code concentrates.
  const entryPattern = /(^|\/)(main|index|app|server|cli|entry|bootstrap)\.[a-z]+$|__main__\.py$/i;
  const navigation: Array<{ path: string; why: string }> = [];
  for (const path of files.filter((file) => entryPattern.test(file)).slice(0, 4)) {
    navigation.push({ path, why: "Looks like an entry point by name." });
  }
  for (const extension of extensionPoints.slice(0, 4)) {
    navigation.push({ path: extension.path, why: `Imported by ${extension.fanIn} file${extension.fanIn === 1 ? "" : "s"} — a good place to see the core API.` });
  }
  if (testFiles.length > 0) navigation.push({ path: testFiles[0], why: "A real test file — shows how the project exercises its own code." });

  // 6. Real open issues from GitHub (never invented).
  const issues = await fetchIssues(fetchImpl, owner, name, token, url);

  // 7. Practice tasks — clearly marked as educational, not real issues.
  const topFile = extensionPoints[0]?.path ?? files[0] ?? "";
  const practiceTasks: ContributionTask[] = [
    {
      title: "Add a test around the most-imported module",
      description: `Write a small test that calls into ${topFile || "a core module"} using the existing test layout. This is a practice exercise, not a real issue.`,
      files: [topFile, ...(testFiles.slice(0, 1))].filter(Boolean),
      realIssue: false,
    },
    {
      title: "Document an extension point",
      description: `Explain in your own words what ${topFile || "the core module"} exports and why other files import it. Practice task — not a tracked issue.`,
      files: [topFile].filter(Boolean),
      realIssue: false,
    },
    {
      title: "Trace one import chain",
      description: "Pick an entry point from the navigation list above and follow the imports until you reach the core. Practice task — not a real issue.",
      files: navigation.slice(0, 2).map((item) => item.path),
      realIssue: false,
    },
  ];

  return {
    repository: { owner, name, commitSha: structure.commitSha, url },
    documents,
    navigation: dedupeNavigation(navigation),
    localDev,
    testing: { files: testFiles.slice(0, 20), frameworks: [...frameworks], notes: testNotes },
    extensionPoints,
    issues,
    issuesNote:
      issues.length > 0
        ? `Retrieved from the GitHub API (${issues.length} open issue${issues.length === 1 ? "" : "s"}).`
        : "Open issues could not be retrieved from GitHub right now. No issues are shown rather than invented ones.",
    practiceTasks,
  };
}

function dedupeNavigation(entries: Array<{ path: string; why: string }>): Array<{ path: string; why: string }> {
  const seen = new Set<string>();
  const out: Array<{ path: string; why: string }> = [];
  for (const entry of entries) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    out.push(entry);
  }
  return out;
}

async function readRepositoryFile(
  db: Db,
  analysisId: string,
  repository: { owner: string; name: string },
  commitSha: string,
  path: string,
  allowUnindexed = false,
): Promise<string | null> {
  const row = await db.from("files").select("hash").eq("analysis_id", analysisId).eq("path", path).maybeSingle();
  if (row.data && typeof row.data.hash === "string") {
    try {
      return await sourceAtCommit(repository, commitSha, path, row.data.hash);
    } catch {
      return null;
    }
  }
  if (!allowUnindexed) return null;
  try {
    const buffer = await fetchFileAt(repository, commitSha, path);
    return buffer ? buffer.toString("utf8") : null;
  } catch {
    return null;
  }
}

type GitHubIssue = {
  number: number;
  title: string;
  html_url: string;
  labels?: Array<{ name?: string }>;
  comments?: number;
  updated_at?: string;
  pull_request?: unknown;
};

async function fetchIssues(fetchImpl: FetchLike, owner: string, name: string, token: string | null, repoUrl: string): Promise<ContributionIssue[]> {
  try {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "cartograph-tutor" };
    if (token && token.trim() !== "" && !token.includes("replace-me")) headers.Authorization = `Bearer ${token.trim()}`;
    const response = await fetchImpl(`https://api.github.com/repos/${owner}/${name}/issues?state=open&sort=updated&direction=desc&per_page=15`, { headers });
    if (!response.ok) return [];
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    return (data as GitHubIssue[])
      .filter((issue) => typeof issue.number === "number" && typeof issue.title === "string" && issue.pull_request === undefined)
      .map((issue) => {
        const labels = (issue.labels ?? []).map((label) => label.name ?? "").filter((label) => label !== "");
        return {
          number: issue.number,
          title: issue.title,
          url: issue.html_url || `${repoUrl}/issues/${issue.number}`,
          labels,
          comments: typeof issue.comments === "number" ? issue.comments : 0,
          updatedAt: issue.updated_at ?? "",
          goodFirstIssue: labels.some((label) => /good[ -]first[ -]issue/i.test(label)),
        };
      });
  } catch {
    return [];
  }
}
