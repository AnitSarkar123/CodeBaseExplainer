import { createHash } from "node:crypto";
import type { Db } from "../agent/context.ts";
import type { SectionBundle } from "../ai/prompts.ts";
import { PROMPT_VERSION } from "../ai/prompts.ts";
import { selectSubsystems, type PlannedSection, type Structure, type Subsystem } from "./select.ts";
import type { WikiMode } from "./modes.ts";

// Reading the stored structure and cutting one section's evidence bundle out
// of it. The queries here are server code; the bundle itself is plain data.
// Caps keep one section's prompt inside the free tier's context budget: a
// section documents its own evidence, not the whole repository.

export type Loaded = Structure & {
  organizationId: string;
  repository: { owner: string; name: string };
  commitSha: string;
  projectId: string;
};

const FILE_CAP = 5_000;
const EDGE_CAP = 5_000;
const ROUTE_CAP = 1_000;
const SYMBOL_CAP = 2_000;
const CALL_CAP = 2_000;
/** Symbols carried into one bundle, regardless of how many the analysis stored. */
const BUNDLE_SYMBOL_CAP = 600;
const BUNDLE_FILE_CAP = 500;
const BUNDLE_EDGE_CAP = 400;
const BUNDLE_ROUTE_CAP = 100;
const BUNDLE_CALL_CAP = 300;

function readRange(value: unknown): { start: number; end: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as { start?: unknown; end?: unknown };
  return typeof raw.start === "number" && typeof raw.end === "number" ? { start: raw.start, end: raw.end } : null;
}

export async function loadStructure(db: Db, analysisId: string): Promise<Loaded> {
  const [analysis, files, edges, routes, symbols, calls] = await Promise.all([
    db.from("analyses").select("organization_id, project_id, commit_sha, detected_projects, projects(repo_owner, repo_name)").eq("id", analysisId).maybeSingle(),
    db.from("files").select("path,fan_in,fan_out").eq("analysis_id", analysisId).limit(FILE_CAP),
    db.from("edges").select("source:files!edges_source_file_id_organization_id_fkey(path),target:files!edges_target_file_id_organization_id_fkey(path),kind").eq("analysis_id", analysisId).limit(EDGE_CAP),
    db.from("routes").select("path,method,file:files(path)").eq("analysis_id", analysisId).limit(ROUTE_CAP),
    db.from("symbols").select("name,kind,signature,source_range,file:files(path)").eq("analysis_id", analysisId).limit(SYMBOL_CAP),
    db.from("relationships").select("from_qualified_name,to_qualified_name").eq("analysis_id", analysisId).eq("kind", "call").eq("resolution_status", "resolved").limit(CALL_CAP),
  ]);
  for (const result of [analysis, files, edges, routes, symbols, calls]) {
    if (result.error) throw new Error(`loading the structure failed: ${result.error.message}`);
  }
  if (!analysis.data || !analysis.data.commit_sha || typeof analysis.data.projects?.repo_owner !== "string") {
    throw new Error("the analysis is not complete enough to document");
  }
  return {
    organizationId: analysis.data.organization_id,
    projectId: analysis.data.project_id,
    repository: { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name },
    commitSha: analysis.data.commit_sha,
    // Row order out of the database is not guaranteed, and these lists feed
    // the content hash; sort everything so an unchanged repository hashes to
    // the same bundle twice.
    files: (files.data ?? []).map((row) => ({ path: row.path, fanIn: row.fan_in ?? 0, fanOut: row.fan_out ?? 0 })).sort(byPath),
    edges: (edges.data ?? []).map((row) => ({ source: row.source?.path ?? "", target: row.target?.path ?? "", kind: String(row.kind ?? "import") })).sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target) || a.kind.localeCompare(b.kind)),
    routes: (routes.data ?? []).map((row) => ({ file: row.file?.path ?? "", method: row.method, pattern: row.path })).sort((a, b) => a.method.localeCompare(b.method) || a.pattern.localeCompare(b.pattern)),
    symbols: (symbols.data ?? []).map((row) => ({ name: row.name, kind: row.kind, file: row.file?.path ?? "", signature: row.signature ?? "", range: readRange(row.source_range) })).sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name)),
    calls: (calls.data ?? []).map((row) => ({ caller: row.from_qualified_name, callee: row.to_qualified_name ?? "" })).sort((a, b) => a.caller.localeCompare(b.caller) || a.callee.localeCompare(b.callee)),
    projects: readProjects(analysis.data.detected_projects),
  };
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path.localeCompare(b.path);
}

function readProjects(detected: unknown): string[] {
  if (!Array.isArray(detected)) return [];
  return detected.filter((name): name is string => typeof name === "string");
}

/** The repository-wide facts synthesis sections consume, same shapes as the single-document wiki input. */
export function insightsOf(structure: Loaded): {
  cycles: never[];
  unimported: string[];
  heavilyImported: Array<{ path: string; fanIn: number }>;
  longFiles: Array<{ path: string; lines: number }>;
} {
  const imported = new Set(structure.edges.map((edge) => edge.target));
  return {
    // Cycles are absent here as in the single-document wiki: the stored rows
    // are not parser-shaped, and a computed guess is worse than the absence.
    cycles: [],
    unimported: structure.files.filter((file) => !imported.has(file.path)).slice(0, 30).map((file) => file.path),
    heavilyImported: [...structure.files]
      .sort((a, b) => b.fanIn - a.fanIn)
      .slice(0, 10)
      .map((file) => ({ path: file.path, fanIn: file.fanIn })),
    // Line counts are not loaded here; an empty list states that, and the
    // long-file insight stays with the single-document input that has them.
    longFiles: [],
  };
}

/**
 * The evidence one section is written from — and, hashed, the cache key. Two
 * sections of the same repository get different bundles; the same section of
 * an unchanged repository gets a byte-identical one.
 */
export function buildBundle(
  structure: Loaded,
  section: PlannedSection,
  subsystems: Subsystem[],
  summaries: SectionBundle["summaries"],
): SectionBundle {
  const base = {
    repository: structure.repository,
    commitSha: structure.commitSha,
    template: section.template,
    mode: section.sectionPath.startsWith("root:") ? "synthesis" : section.kind,
    dir: section.dir,
    files: [] as SectionBundle["files"],
    internalEdges: [] as SectionBundle["internalEdges"],
    incoming: [] as SectionBundle["incoming"],
    outgoing: [] as SectionBundle["outgoing"],
    routes: [] as SectionBundle["routes"],
    calls: [] as SectionBundle["calls"],
    summaries,
    insights: insightsOf(structure),
    counts: {
      files: structure.files.length,
      edges: structure.edges.length,
      routes: structure.routes.length,
      symbols: structure.symbols.length,
      calls: structure.calls.length,
    },
    projects: structure.projects,
  };

  if (section.dir === null) return base;

  const sub = subsystems.find((candidate) => candidate.dir === section.dir);
  if (!sub) throw new Error(`section ${section.sectionPath} has no subsystem`);
  const members = new Set(sub.files);
  const filesByPath = new Map(structure.files.map((file) => [file.path, file]));
  // One budget across the whole bundle: the cap is on what the model reads,
  // not on any single file.
  let symbolBudget = BUNDLE_SYMBOL_CAP;
  const symbolsByFile = new Map<string, SectionBundle["files"][number]["symbols"]>();
  for (const sym of structure.symbols) {
    if (!members.has(sym.file) || symbolBudget <= 0) continue;
    const list = symbolsByFile.get(sym.file) ?? [];
    list.push({ name: sym.name, kind: sym.kind, signature: sym.signature, ...(sym.range ? { range: sym.range } : {}) });
    symbolBudget--;
    symbolsByFile.set(sym.file, list);
  }

  base.files = sub.files
    .map((path) => {
      const file = filesByPath.get(path);
      return {
        path,
        fanIn: file?.fanIn ?? 0,
        fanOut: file?.fanOut ?? 0,
        symbols: symbolsByFile.get(path) ?? [],
      };
    })
    .slice(0, BUNDLE_FILE_CAP);

  const internal: SectionBundle["internalEdges"] = [];
  const incoming: SectionBundle["incoming"] = [];
  const outgoing: SectionBundle["outgoing"] = [];
  for (const edge of structure.edges) {
    const sourceIn = members.has(edge.source);
    const targetIn = members.has(edge.target);
    if (sourceIn && targetIn) {
      if (internal.length < BUNDLE_EDGE_CAP) internal.push(edge);
    } else if (targetIn) {
      if (incoming.length < BUNDLE_EDGE_CAP) incoming.push(edge);
    } else if (sourceIn) {
      if (outgoing.length < BUNDLE_EDGE_CAP) outgoing.push(edge);
    }
  }
  base.internalEdges = internal;
  base.incoming = incoming;
  base.outgoing = outgoing;

  base.routes = structure.routes.filter((route) => members.has(route.file)).slice(0, BUNDLE_ROUTE_CAP);

  // A call's location is its caller symbol's file: relationships carry the
  // caller's file, and qualified names are matched against stored symbols.
  const symbolsByQualifiedName = new Map(structure.symbols.map((sym) => [sym.name, sym]));
  const calls: SectionBundle["calls"] = [];
  for (const call of structure.calls) {
    const caller = symbolsByQualifiedName.get(call.caller);
    if (!caller || !members.has(caller.file)) continue;
    if (calls.length >= BUNDLE_CALL_CAP) break;
    calls.push(call);
  }
  base.calls = calls;

  return base;
}

/** sha256 over everything that decides this section's content. */
export function contentHash(bundle: SectionBundle): string {
  return createHash("sha256")
    .update(JSON.stringify({ version: PROMPT_VERSION, template: bundle.template, mode: bundle.mode, bundle }))
    .digest("hex");
}

/**
 * The subsystem list a plan will produce, used by the enqueue path before any
 * section exists. Selection is deterministic, so this is the same set the
 * worker recomputes.
 */
export function subsystemsOf(structure: Loaded, mode: WikiMode): Subsystem[] {
  return selectSubsystems(structure, mode);
}
