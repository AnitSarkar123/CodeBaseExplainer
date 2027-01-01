import { foldDirectories } from "../graph/fold.ts";
import { MODE_CONFIGS, type WikiMode } from "./modes.ts";

// Which sections this repository's stored structure can actually support.
// Pure: structure in, plan out — runnable from a plain script. A template
// whose evidence is absent is not planned at all; a section without evidence
// is a defect, not a section. Nothing here decides that two files are
// connected: every edge named below came from the parser.

export type StructureFile = { path: string; fanIn: number; fanOut: number };
export type StructureEdge = { source: string; target: string; kind: string };
export type StructureSymbol = { name: string; kind: string; file: string; signature: string; range?: { start: number; end: number } | null };

export type Structure = {
  files: StructureFile[];
  edges: StructureEdge[];
  routes: Array<{ file: string; method: string; pattern: string }>;
  symbols: StructureSymbol[];
  /** Resolved call edges, caller → callee qualified names. */
  calls: Array<{ caller: string; callee: string }>;
  /** Project names the parser detected, e.g. ["cartograph"]. */
  projects: string[];
};

export type Subsystem = {
  /** The surviving directory, "." for the repository root. */
  dir: string;
  /** Every file folded into it, sorted. */
  files: string[];
};

export type TemplateId =
  | "overview"
  | "stack"
  | "structure"
  | "architecture"
  | "modules"
  | "entry-points"
  | "flows"
  | "endpoints"
  | "classes-functions"
  | "patterns"
  | "data-structures"
  | "concurrency"
  | "background"
  | "error-handling"
  | "extension"
  | "contributing"
  | "deployment"
  | "diagram-architecture"
  | "diagram-sequence"
  | "diagram-data-flow";

export type SectionKind = "subsystem" | "synthesis" | "diagram";

export type PlannedSection = {
  sectionPath: string;
  kind: SectionKind;
  title: string;
  template: TemplateId;
  /** Set only on subsystem sections: the directory they document. */
  dir: string | null;
};

export type Plan = {
  mode: WikiMode;
  subsystems: Subsystem[];
  sections: PlannedSection[];
  /** Templates the relevance rule turned away, named for the metrics row. */
  skippedTemplates: TemplateId[];
};

type Evidence = (s: Structure, subsystems: Subsystem[]) => boolean;

type Template = { id: TemplateId; title: string; evidence: Evidence };

/**
 * Synthesis templates in document order. Each is planned only when its
 * evidence exists in the stored structure. The contribution guide is written
 * from the stored structure too — entry modules, heavily imported files,
 * subsystem summaries and test files — and says plainly where the parsed
 * structure holds no setup instructions.
 */
const SYNTHESIS_TEMPLATES: Template[] = [
  { id: "overview", title: "Overview", evidence: (s) => s.files.length > 0 },
  { id: "stack", title: "Stack", evidence: (s) => s.projects.length > 0 },
  { id: "structure", title: "Structure", evidence: (s) => s.files.length > 0 },
  { id: "architecture", title: "Architecture", evidence: (s) => s.edges.length > 0 },
  { id: "modules", title: "Modules", evidence: (_s, subsystems) => subsystems.length > 0 },
  { id: "entry-points", title: "Entry points", evidence: (s) => s.routes.length > 0 },
  { id: "flows", title: "Key flows", evidence: (s) => s.calls.length > 0 },
  { id: "endpoints", title: "API endpoints", evidence: (s) => s.routes.length > 0 },
  { id: "classes-functions", title: "Classes and functions", evidence: (s) => s.symbols.length > 0 },
  { id: "patterns", title: "Patterns", evidence: hasRepeatedCategory },
  { id: "data-structures", title: "Data structures", evidence: hasTypeSymbols },
  { id: "concurrency", title: "Concurrency", evidence: hasConcurrencyEvidence },
  { id: "background", title: "Background processing", evidence: hasBackgroundEvidence },
  { id: "error-handling", title: "Error handling", evidence: hasErrorEvidence },
  { id: "extension", title: "Extension points", evidence: hasExtensionEvidence },
  { id: "contributing", title: "Contribution guide", evidence: (s) => s.files.length > 0 },
  { id: "deployment", title: "Deployment", evidence: hasDeploymentEvidence },
];

// A pattern needs at least three files shaped the same way, read off the
// extension the parser stored.
function hasRepeatedCategory(s: Structure): boolean {
  const byExtension = new Map<string, number>();
  for (const f of s.files) {
    const dot = f.path.lastIndexOf(".");
    const ext = dot <= 0 ? "(none)" : f.path.slice(dot + 1);
    byExtension.set(ext, (byExtension.get(ext) ?? 0) + 1);
  }
  return [...byExtension.values()].some((n) => n >= 3);
}

const TYPE_KINDS = new Set(["class", "interface", "type", "enum"]);

function hasTypeSymbols(s: Structure): boolean {
  return s.symbols.some((sym) => TYPE_KINDS.has(sym.kind));
}

function hasConcurrencyEvidence(s: Structure): boolean {
  return s.symbols.some((sym) => /async|promise/i.test(sym.signature));
}

function hasBackgroundEvidence(s: Structure): boolean {
  return s.symbols.some((sym) => /worker|queue|job|schedul|cron/i.test(sym.name));
}

function hasErrorEvidence(s: Structure): boolean {
  return s.symbols.some((sym) => /error|except|catch|fail/i.test(sym.name));
}

// An extension point is a file at least three distinct outside files depend
// on; that is the stored fan-in, not a guess about intent.
function hasExtensionEvidence(s: Structure): boolean {
  return s.files.some((f) => f.fanIn >= 3);
}

function hasDeploymentEvidence(s: Structure): boolean {
  return s.files.some(
    (f) =>
      /(^|\/)(dockerfile(\..+)?|docker-compose\..+|vercel\.json|fly\.toml|render\.yaml|netlify\.toml|procfile)$/i.test(f.path) ||
      /(^|\/)\.github\/workflows\//.test(f.path),
  );
}

const TEMPLATE_BY_ID = new Map(SYNTHESIS_TEMPLATES.map((t) => [t.id, t]));

function directoryOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "." : path.slice(0, i);
}

/**
 * Cluster the stored files into subsystems with the same folding the map uses,
 * then keep the mode's budget of the most depended-upon groups. fanIn decides
 * the order; ties break on file count, then name, so the plan is stable.
 */
export function selectSubsystems(structure: Structure, mode: WikiMode): Subsystem[] {
  const fanIn = new Map(structure.files.map((f) => [f.path, f.fanIn]));
  const folding = foldDirectories(structure.files.map((f) => ({ path: f.path, module: directoryOf(f.path) })));
  const ranked = folding.groups
    .map((group) => ({
      dir: group.dir,
      files: group.files,
      weight: group.files.reduce((sum, path) => sum + (fanIn.get(path) ?? 0), 0),
    }))
    .sort((a, b) => b.weight - a.weight || b.files.length - a.files.length || a.dir.localeCompare(b.dir));

  const cap = MODE_CONFIGS[mode].subsystemCap;
  const kept = cap === null ? ranked : ranked.slice(0, cap);
  // Back in repository order so the document reads top-down.
  return kept.map(({ dir, files }) => ({ dir, files })).sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Every folded group, ignoring the mode's section budget — diagrams show the whole tree. */
export function allSubsystems(structure: Structure): Subsystem[] {
  return selectSubsystems(structure, "exhaustive");
}

export function planSections(structure: Structure, mode: WikiMode): Plan {
  const subsystems = selectSubsystems(structure, mode);
  const sections: PlannedSection[] = [];
  const skipped: TemplateId[] = [];

  for (const templateId of MODE_CONFIGS[mode].templates) {
    const template = TEMPLATE_BY_ID.get(templateId);
    if (!template) continue;
    if (!template.evidence(structure, subsystems)) {
      skipped.push(templateId);
      continue;
    }
    sections.push({
      sectionPath: `root:${templateId}`,
      kind: "synthesis",
      title: template.title,
      template: templateId,
      dir: null,
    });
  }

  // One section per kept subsystem, in every mode: the clusters are the
  // evidence, so they always have some.
  for (const sub of subsystems) {
    sections.push({
      sectionPath: `subsystem:${sub.dir}`,
      kind: "subsystem",
      title: sub.dir === "." ? "Repository root" : sub.dir,
      template: "modules",
      dir: sub.dir,
    });
  }

  for (const diagramId of MODE_CONFIGS[mode].diagrams) {
    if (!diagramEvidence(diagramId, structure)) {
      skipped.push(diagramId);
      continue;
    }
    sections.push({
      sectionPath: `diagram:${diagramId.slice("diagram-".length)}`,
      kind: "diagram",
      title: diagramTitle(diagramId),
      template: diagramId,
      dir: null,
    });
  }

  return { mode, subsystems, sections, skippedTemplates: skipped };
}

function diagramEvidence(id: TemplateId, s: Structure): boolean {
  if (id === "diagram-architecture" || id === "diagram-data-flow") return s.edges.length > 0;
  if (id === "diagram-sequence") return s.calls.length > 0;
  return false;
}

function diagramTitle(id: TemplateId): string {
  if (id === "diagram-architecture") return "Architecture diagram";
  if (id === "diagram-sequence") return "Call sequence diagram";
  return "Data-flow diagram";
}
