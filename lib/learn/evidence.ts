import type { Db } from "../agent/context.ts";
import { loadStructure, type Loaded } from "../wiki/evidence.ts";
import { allSubsystems, type Structure, type StructureFile } from "../wiki/select.ts";

// Evidence for one Visual Learn generation run. The model sees a compact
// summary of the stored parse — subsystems, the most imported files, the
// import counts between subsystems, and the named symbols in the hotspot
// files — and nothing else. Every node and edge a lesson draws is checked
// against this data before it is stored.

const HOTSPOT_CAP = 80;
const CONNECTION_CAP = 160;
const SUBSYSTEM_CAP = 80;
const SYMBOLS_PER_FILE = 16;
const SYMBOL_FILE_CAP = 40;

export type LearnEvidence = {
  repository: { owner: string; name: string };
  commitSha: string;
  fileCount: number;
  edgeCount: number;
  subsystems: Array<{ dir: string; files: number }>;
  /** Acceptable node prefixes: subsystem directories and hotspot file paths. */
  components: string[];
  hotspots: Array<{ path: string; fanIn: number; fanOut: number }>;
  connections: Array<{ from: string; to: string; count: number }>;
  symbols: Array<{ file: string; names: Array<{ name: string; kind: string }> }>;
};

export function filesUnder(prefix: string, files: StructureFile[]): string[] {
  if (files.some((file) => file.path === prefix)) return [prefix];
  const dir = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return files.filter((file) => file.path.startsWith(`${dir}/`)).map((file) => file.path);
}

export function fileSet(prefixes: readonly string[], files: StructureFile[]): Set<string> {
  const set = new Set<string>();
  for (const prefix of prefixes) for (const path of filesUnder(prefix, files)) set.add(path);
  return set;
}

/** How many stored import edges run from the first prefix set to the second. */
export function countImports(
  from: Set<string>,
  to: Set<string>,
  edges: readonly Structure["edges"][number][],
): number {
  let count = 0;
  for (const edge of edges) if (from.has(edge.source) && to.has(edge.target)) count += 1;
  return count;
}

export function buildLearnEvidence(structure: Structure, repository: LearnEvidence["repository"], commitSha: string): LearnEvidence {
  const subsystems = allSubsystems(structure);

  const hotspots = [...structure.files]
    .sort((a, b) => b.fanIn - a.fanIn || b.fanOut - a.fanOut || a.path.localeCompare(b.path))
    .slice(0, HOTSPOT_CAP)
    .map((file) => ({ path: file.path, fanIn: file.fanIn, fanOut: file.fanOut }));

  // File → subsystem directory, so an edge can be rolled up to its directories.
  const dirOf = new Map<string, string>();
  for (const subsystem of subsystems) for (const path of subsystem.files) dirOf.set(path, subsystem.dir);

  const pairCounts = new Map<string, { from: string; to: string; count: number }>();
  for (const edge of structure.edges) {
    const from = dirOf.get(edge.source);
    const to = dirOf.get(edge.target);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}\u0000${to}`;
    const entry = pairCounts.get(key);
    if (entry) entry.count += 1;
    else pairCounts.set(key, { from, to, count: 1 });
  }
  const connections = [...pairCounts.values()]
    .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
    .slice(0, CONNECTION_CAP);

  const symbolsByFile = new Map<string, Array<{ name: string; kind: string }>>();
  for (const symbol of structure.symbols) {
    const list = symbolsByFile.get(symbol.file) ?? [];
    if (list.length < SYMBOLS_PER_FILE && !list.some((item) => item.name === symbol.name)) {
      list.push({ name: symbol.name, kind: symbol.kind });
    }
    symbolsByFile.set(symbol.file, list);
  }
  const symbols: LearnEvidence["symbols"] = hotspots
    .filter((file) => (symbolsByFile.get(file.path) ?? []).length > 0)
    .slice(0, SYMBOL_FILE_CAP)
    .map((file) => ({ file: file.path, names: symbolsByFile.get(file.path) ?? [] }));

  return {
    repository,
    commitSha,
    fileCount: structure.files.length,
    edgeCount: structure.edges.length,
    subsystems: subsystems
      .map((subsystem) => ({ dir: subsystem.dir, files: subsystem.files.length }))
      .sort((a, b) => b.files - a.files || a.dir.localeCompare(b.dir))
      .slice(0, SUBSYSTEM_CAP),
    components: [...subsystems.map((subsystem) => subsystem.dir), ...hotspots.map((file) => file.path)],
    hotspots,
    connections,
    symbols,
  };
}

export async function loadLearnEvidence(db: Db, analysisId: string): Promise<{ structure: Loaded; evidence: LearnEvidence }> {
  const structure: Loaded = await loadStructure(db, analysisId);
  return { structure, evidence: buildLearnEvidence(structure, structure.repository, structure.commitSha) };
}
