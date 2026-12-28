import type { Db } from "../agent/context.ts";
import { sourceAtCommit } from "../retrieval/source.ts";

// Deterministic grounding loaded straight from the stored parse. This is the
// evidence the verifier trusts: file paths, line counts, symbol names, parsed
// edges and routes. The model pass gets a summary of it plus a few fresh file
// excerpts, never the other way round.

const FILE_CAP = 8_000;
const SYMBOL_CAP = 8_000;
const EDGE_CAP = 8_000;
const ROUTE_CAP = 500;
const EXCERPT_FILES = 3;
const EXCERPT_LINES = 50;

export type VerificationEvidence = {
  repository: { owner: string; name: string };
  commitSha: string;
  files: Map<string, { lines: number | null; hash: string | null }>;
  symbols: Map<string, string>;
  edges: Set<string>;
  routes: Array<{ method: string; path: string; file: string }>;
};

export function edgeKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

type PathRow = { path: string } | Array<{ path: string }> | null;

function pathOf(value: PathRow): string {
  if (Array.isArray(value)) return value[0]?.path ?? "";
  return value?.path ?? "";
}

export async function loadVerificationEvidence(db: Db, analysisId: string): Promise<VerificationEvidence | null> {
  const [analysis, files, symbols, edges, routes] = await Promise.all([
    db.from("analyses").select("commit_sha, projects(repo_owner, repo_name)").eq("id", analysisId).maybeSingle(),
    db.from("files").select("path, lines, hash").eq("analysis_id", analysisId).limit(FILE_CAP),
    db.from("symbols").select("name, file:files(path)").eq("analysis_id", analysisId).limit(SYMBOL_CAP),
    db
      .from("edges")
      .select("source:files!edges_source_file_id_organization_id_fkey(path), target:files!edges_target_file_id_organization_id_fkey(path)")
      .eq("analysis_id", analysisId)
      .limit(EDGE_CAP),
    db.from("routes").select("path, method, file:files(path)").eq("analysis_id", analysisId).limit(ROUTE_CAP),
  ]);
  if (analysis.error || !analysis.data) return null;
  const project = analysis.data.projects as { repo_owner?: string; repo_name?: string } | null;
  if (!project || typeof project.repo_owner !== "string") return null;

  const fileMap = new Map<string, { lines: number | null; hash: string | null }>();
  for (const row of files.data ?? []) fileMap.set(row.path, { lines: row.lines ?? null, hash: row.hash ?? null });

  const symbolMap = new Map<string, string>();
  for (const row of symbols.data ?? []) {
    const file = pathOf(row.file as PathRow);
    if (row.name && !symbolMap.has(row.name)) symbolMap.set(row.name, file);
  }

  const edgeSet = new Set<string>();
  for (const row of edges.data ?? []) {
    const from = pathOf(row.source as PathRow);
    const to = pathOf(row.target as PathRow);
    if (from !== "" && to !== "") edgeSet.add(edgeKey(from, to));
  }

  return {
    repository: { owner: project.repo_owner, name: project.repo_name ?? "" },
    commitSha: analysis.data.commit_sha ?? "",
    files: fileMap,
    symbols: symbolMap,
    edges: edgeSet,
    routes: (routes.data ?? []).map((row) => ({
      method: row.method ?? "",
      path: row.path ?? "",
      file: pathOf(row.file as PathRow),
    })),
  };
}

/** Fresh, hash-verified excerpts for the cited files (bounded). */
export async function fetchEvidenceExcerpts(evidence: VerificationEvidence, cited: readonly string[]): Promise<string> {
  const unique = [...new Set(cited)].filter((path) => evidence.files.has(path)).slice(0, EXCERPT_FILES);
  const parts: string[] = [];
  for (const path of unique) {
    const info = evidence.files.get(path);
    if (!info?.hash) continue;
    try {
      const text = await sourceAtCommit(evidence.repository, evidence.commitSha, path, info.hash);
      const snippet = text.split("\n").slice(0, EXCERPT_LINES).join("\n");
      parts.push(`--- ${path} (first ${EXCERPT_LINES} lines) ---\n${snippet}`);
    } catch {
      // A file that changed since indexing is not quoted; the deterministic
      // evidence still counts.
    }
  }
  return parts.join("\n\n");
}

/** A bounded, text summary of the stored evidence for the verification prompt. */
export function evidenceSummary(evidence: VerificationEvidence): string {
  const files = [...evidence.files.keys()].slice(0, 150);
  const symbols = [...evidence.symbols.entries()].slice(0, 150).map(([name, file]) => `${name} (${file})`);
  const edges = [...evidence.edges].slice(0, 120).map((key) => key.replace("\u0000", " → "));
  const routes = evidence.routes.slice(0, 40).map((route) => `${route.method} ${route.path} (${route.file})`);
  return JSON.stringify(
    {
      repository: `${evidence.repository.owner}/${evidence.repository.name}`,
      commit: evidence.commitSha,
      fileCount: evidence.files.size,
      symbolCount: evidence.symbols.size,
      edgeCount: evidence.edges.size,
      files,
      symbols,
      edges,
      routes,
    },
    null,
    1,
  );
}
