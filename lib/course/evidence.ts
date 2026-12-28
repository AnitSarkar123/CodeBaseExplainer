import type { Db } from "../agent/context.ts";
import type { Loaded } from "../wiki/evidence.ts";
import { allSubsystems } from "../wiki/select.ts";
import { edgeKey, symbolKey, type CourseGrounding, type CourseLessonPlan, type CourseSubject } from "./schema.ts";
import { eligibleSubjects } from "./subjects.ts";

// Evidence for the course pipeline. The outline sees the whole repository's
// stored structure plus the titles of any DeepWiki sections; each lesson sees
// only its scope — the files, symbols, imports and routes the plan anchored it
// on. Everything a lesson may cite is in its bundle.

const OUTLINE_HOTSPOTS = 30;
const OUTLINE_CONNECTIONS = 60;
const OUTLINE_SYMBOLS = 20;
const EXCERPT_CHARS = 600;
const LESSON_FILE_CAP = 24;
const LESSON_IMPORT_CAP = 60;
const LESSON_SYMBOL_CAP = 12;

export type WikiDigest = Array<{ path: string; title: string; excerpt: string }>;

export type OutlineEvidence = {
  repository: { owner: string; name: string };
  commitSha: string;
  fileCount: number;
  edgeCount: number;
  projects: string[];
  subsystems: Array<{ dir: string; files: number }>;
  hotspots: Array<{ path: string; fanIn: number; fanOut: number }>;
  connections: Array<{ from: string; to: string; count: number }>;
  routes: Array<{ method: string; pattern: string; file: string }>;
  symbols: Array<{ file: string; names: string[] }>;
  wiki: Array<{ path: string; title: string; excerpt: string }>;
  /** Subjects this structure can justify — the only ones a lesson may use. */
  eligibleSubjects: CourseSubject[];
};

export type LessonEvidence = {
  plan: CourseLessonPlan;
  repository: { owner: string; name: string };
  commitSha: string;
  files: Array<{
    path: string;
    fanIn: number;
    fanOut: number;
    symbols: Array<{ name: string; kind: string; signature: string }>;
  }>;
  imports: Array<{ from: string; to: string }>;
  routes: Array<{ method: string; pattern: string; file: string }>;
  symbols: Array<{ file: string; name: string; kind: string; signature: string }>;
  wiki: Array<{ path: string; title: string; excerpt: string }>;
};

export function buildGrounding(structure: Pick<Loaded, "files" | "edges" | "symbols">): CourseGrounding {
  return {
    files: new Set(structure.files.map((file) => file.path)),
    symbols: new Set(structure.symbols.map((symbol) => symbol.name)),
    edges: new Set(structure.edges.map((edge) => edgeKey(edge.source, edge.target))),
    fileSymbols: new Set(structure.symbols.map((symbol) => symbolKey(symbol.file, symbol.name))),
  };
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "." : path.slice(0, slash);
}

function excerpt(body: string): string {
  const flat = body.replace(/\[\[(?:file|symbol):[^\]]+\]\]/g, "").replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat;
}

export async function loadWikiDigest(db: Db, analysisId: string): Promise<WikiDigest> {
  const { data, error } = await db
    .from("wiki_sections")
    .select("section_path, title, body")
    .eq("analysis_id", analysisId)
    .order("section_path")
    .limit(60);
  if (error) return [];
  return (data ?? [])
    .filter((row) => typeof row.body === "string" && row.body.length > 0)
    .map((row) => ({ path: row.section_path, title: row.title, excerpt: excerpt(row.body) }));
}

export function buildOutlineEvidence(structure: Loaded, wiki: WikiDigest): OutlineEvidence {
  const subsystems = allSubsystems(structure);

  const hotspots = [...structure.files]
    .sort((a, b) => b.fanIn - a.fanIn || b.fanOut - a.fanOut || a.path.localeCompare(b.path))
    .slice(0, OUTLINE_HOTSPOTS)
    .map((file) => ({ path: file.path, fanIn: file.fanIn, fanOut: file.fanOut }));

  const dirOf = new Map<string, string>();
  for (const subsystem of subsystems) for (const path of subsystem.files) dirOf.set(path, subsystem.dir);

  const pairs = new Map<string, { from: string; to: string; count: number }>();
  for (const edge of structure.edges) {
    const from = dirOf.get(edge.source);
    const to = dirOf.get(edge.target);
    if (!from || !to || from === to) continue;
    const key = `${from}\u0000${to}`;
    const entry = pairs.get(key);
    if (entry) entry.count += 1;
    else pairs.set(key, { from, to, count: 1 });
  }
  const connections = [...pairs.values()]
    .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
    .slice(0, OUTLINE_CONNECTIONS);

  const byFile = new Map<string, string[]>();
  for (const symbol of structure.symbols) {
    const list = byFile.get(symbol.file) ?? [];
    if (list.length < 8 && !list.includes(symbol.name)) list.push(symbol.name);
    byFile.set(symbol.file, list);
  }
  const symbols = hotspots
    .filter((file) => (byFile.get(file.path) ?? []).length > 0)
    .slice(0, OUTLINE_SYMBOLS)
    .map((file) => ({ file: file.path, names: byFile.get(file.path) ?? [] }));

  return {
    repository: structure.repository,
    commitSha: structure.commitSha,
    fileCount: structure.files.length,
    edgeCount: structure.edges.length,
    projects: structure.projects,
    subsystems: subsystems.map((subsystem) => ({ dir: subsystem.dir, files: subsystem.files.length })).sort((a, b) => b.files - a.files || a.dir.localeCompare(b.dir)),
    hotspots,
    connections,
    routes: structure.routes.slice(0, 40).map((route) => ({ method: route.method, pattern: route.pattern, file: route.file })),
    symbols,
    wiki: wiki.map((section) => ({ path: section.path, title: section.title, excerpt: section.excerpt })),
    eligibleSubjects: eligibleSubjects(structure),
  };
}

function filesForScope(structure: Loaded, plan: CourseLessonPlan): Set<string> {
  const all = new Set(structure.files.map((file) => file.path));
  const picked = new Set<string>();
  for (const file of plan.scope.files) if (all.has(file)) picked.add(file);
  for (const dir of plan.scope.dirs) {
    const prefix = `${dir.replace(/\/$/, "")}/`;
    for (const file of all) if (file === dir || file.startsWith(prefix)) picked.add(file);
  }
  for (const symbol of structure.symbols) {
    if (plan.scope.symbols.includes(symbol.name) && all.has(symbol.file)) picked.add(symbol.file);
  }
  return picked;
}

export function buildLessonEvidence(structure: Loaded, plan: CourseLessonPlan, wiki: WikiDigest): LessonEvidence {
  const scopeFiles = filesForScope(structure, plan);
  const fan = new Map(structure.files.map((file) => [file.path, file]));

  const ranked = [...scopeFiles].sort((a, b) => {
    const fa = fan.get(a);
    const fb = fan.get(b);
    return (fb?.fanIn ?? 0) - (fa?.fanIn ?? 0) || a.localeCompare(b);
  });
  const kept = ranked.slice(0, LESSON_FILE_CAP);
  const keptSet = new Set(kept);

  const symbolsByFile = new Map<string, Array<{ name: string; kind: string; signature: string }>>();
  for (const symbol of structure.symbols) {
    if (!keptSet.has(symbol.file)) continue;
    const list = symbolsByFile.get(symbol.file) ?? [];
    if (list.length < 8) list.push({ name: symbol.name, kind: symbol.kind, signature: symbol.signature });
    symbolsByFile.set(symbol.file, list);
  }

  const files = kept.map((path) => ({
    path,
    fanIn: fan.get(path)?.fanIn ?? 0,
    fanOut: fan.get(path)?.fanOut ?? 0,
    symbols: symbolsByFile.get(path) ?? [],
  }));

  const imports = structure.edges
    .filter((edge) => scopeFiles.has(edge.source) && scopeFiles.has(edge.target))
    .slice(0, LESSON_IMPORT_CAP)
    .map((edge) => ({ from: edge.source, to: edge.target }));

  const routes = structure.routes
    .filter((route) => scopeFiles.has(route.file))
    .map((route) => ({ method: route.method, pattern: route.pattern, file: route.file }));

  const wanted = new Set(plan.scope.symbols);
  const symbols = structure.symbols
    .filter((symbol) => wanted.has(symbol.name))
    .slice(0, LESSON_SYMBOL_CAP)
    .map((symbol) => ({ file: symbol.file, name: symbol.name, kind: symbol.kind, signature: symbol.signature }));

  const scopeDirs = plan.scope.dirs.map((dir) => dir.replace(/\/$/, ""));
  const relevantWiki = wiki.filter((section) => {
    if (section.path.includes(plan.subject)) return true;
    if (section.path.startsWith("root:")) return true;
    return scopeDirs.some((dir) => section.path.includes(dir)) || plan.scope.files.some((file) => section.excerpt.includes(file));
  });

  return {
    plan,
    repository: structure.repository,
    commitSha: structure.commitSha,
    files,
    imports,
    routes,
    symbols,
    wiki: relevantWiki.slice(0, 8),
  };
}

/** Paths a lesson may cite (every file in its scope, before the prompt cap). */
export function scopeFileList(structure: Loaded, plan: CourseLessonPlan): string[] {
  return [...filesForScope(structure, plan)].sort();
}

export function directoryOfFile(path: string): string {
  return directoryOf(path);
}
