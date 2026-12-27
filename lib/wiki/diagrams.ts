import type { Structure, Subsystem } from "./select.ts";

// Mermaid diagrams assembled from stored facts only. There is no model call
// here and nothing can be invented: nodes are the plan's subsystems, edges are
// stored import edges aggregated into them, and sequence messages are resolved
// call edges. The validator still checks every label against the stored graph,
// so a bug in the assembly fails loudly instead of shipping a wrong diagram.

const MAX_ARCH_EDGES = 24;
const MAX_ARCH_NODES = 10;
const MAX_CHAINS = 12;
const MAX_CHAIN_LENGTH = 4;
const MAX_FLOW_EDGES = 40;

const MERMAID_KINDS = new Set(["import", "type", "reexport", "dynamic"]);

export function diagramBody(template: string, structure: Structure, subsystems: Subsystem[]): string {
  if (template === "diagram-architecture") return architectureDiagram(structure, subsystems);
  if (template === "diagram-sequence") return sequenceDiagram(structure);
  if (template === "diagram-data-flow") return dataFlowDiagram(structure, subsystems);
  throw new Error(`no diagram generator for ${template}`);
}

function subsystemOfFile(subsystems: Subsystem[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const sub of subsystems) for (const file of sub.files) map.set(file, sub.dir);
  return map;
}

function labelOf(dir: string): string {
  return dir === "." ? "(root)" : dir;
}

// Test and spec directories clutter an architecture view without carrying
// architecture; the diagram is about the modules that ship.
function isTestDir(dir: string): boolean {
  return dir.split("/").some((segment) => /(^|_)(tests?|specs?)($|_)/i.test(segment));
}

function architectureDiagram(structure: Structure, subsystems: Subsystem[]): string {
  const subOf = subsystemOfFile(subsystems);
  const counts = new Map<string, number>();
  for (const edge of structure.edges) {
    const from = subOf.get(edge.source);
    const to = subOf.get(edge.target);
    if (!from || !to || from === to) continue;
    if (isTestDir(from) || isTestDir(to)) continue;
    const key = `${from}→${to}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  // Keep the busiest modules: nodes are ranked by the import edges touching
  // them, so the diagram stays readable while the direction of flow is real.
  const weight = new Map<string, number>();
  for (const [key, count] of ranked) {
    for (const dir of key.split("→")) weight.set(dir, (weight.get(dir) ?? 0) + count);
  }
  const keptDirs = new Set(
    [...weight.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_ARCH_NODES)
      .map(([dir]) => dir),
  );
  const kept = ranked.filter(([key]) => key.split("→").every((dir) => keptDirs.has(dir))).slice(0, MAX_ARCH_EDGES);

  const ordered = [...keptDirs].sort((a, b) => a.localeCompare(b));
  const id = new Map(ordered.map((dir, i) => [dir, `n${i}`]));

  // Top-down: the repository's spine (core subsystems at top) reads in a
  // docs column much better than a very wide left-to-right strip.
  const lines = ["flowchart TD"];
  for (const dir of ordered) lines.push(`  ${id.get(dir)}["${labelOf(dir)}"]`);
  for (const [key, count] of kept) {
    const [from, to] = key.split("→");
    lines.push(`  ${id.get(from)} -->|"${count}"| ${id.get(to)}`);
  }
  if (lines.length === 1) lines.push("  no cross-subsystem imports in the stored graph");
  return ["```mermaid", ...lines, "```"].join("\n");
}

function dataFlowDiagram(structure: Structure, subsystems: Subsystem[]): string {
  const subOf = subsystemOfFile(subsystems);
  const counts = new Map<string, number>();
  for (const edge of structure.edges) {
    if (!MERMAID_KINDS.has(edge.kind)) continue;
    const from = subOf.get(edge.source);
    const to = subOf.get(edge.target);
    if (!from || !to || from === to) continue;
    const key = `${from}|${edge.kind}|${to}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const kept = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_FLOW_EDGES);

  const used = new Set<string>();
  for (const [key] of kept) {
    const [from, , to] = key.split("|");
    used.add(from);
    used.add(to);
  }
  const ordered = [...used].sort((a, b) => a.localeCompare(b));
  const id = new Map(ordered.map((dir, i) => [dir, `n${i}`]));

  const lines = ["flowchart TD"];
  for (const dir of ordered) lines.push(`  ${id.get(dir)}["${labelOf(dir)}"]`);
  for (const [key, count] of kept) {
    const [from, kind, to] = key.split("|");
    lines.push(`  ${id.get(from)} -- "${kind} ×${count}" --> ${id.get(to)}`);
  }
  if (lines.length === 1) lines.push("  no typed import edges in the stored graph");
  return ["```mermaid", ...lines, "```"].join("\n");
}

/**
 * Chains of resolved call edges, walked from symbols nothing calls into.
 * Depth and count are capped; every arrow is a stored resolved edge.
 */
function sequenceDiagram(structure: Structure): string {
  const known = new Set(structure.symbols.map((sym) => sym.name));
  const edges = structure.calls.filter((call) => known.has(call.caller) && call.callee !== "" && known.has(call.callee));
  const byCaller = new Map<string, string[]>();
  const called = new Set<string>();
  for (const call of edges) {
    const list = byCaller.get(call.caller) ?? [];
    list.push(call.callee);
    byCaller.set(call.caller, list);
    called.add(call.callee);
  }

  const chains: string[][] = [];
  const usedEdges = new Set<string>();
  const roots = [...byCaller.keys()].filter((name) => !called.has(name)).sort((a, b) => a.localeCompare(b));
  for (const root of roots) {
    const stack: string[] = [root];
    const walk = (current: string): void => {
      if (stack.length >= MAX_CHAIN_LENGTH || chains.length >= MAX_CHAINS) return;
      for (const callee of (byCaller.get(current) ?? []).sort((a, b) => a.localeCompare(b))) {
        const edgeKey = `${current}→${callee}`;
        if (usedEdges.has(edgeKey) || stack.includes(callee)) continue;
        usedEdges.add(edgeKey);
        stack.push(callee);
        if (stack.length >= 2) chains.push([...stack]);
        walk(callee);
        stack.pop();
      }
    };
    walk(root);
    if (chains.length >= MAX_CHAINS) break;
  }

  const participants = [...new Set(chains.flat())].sort((a, b) => a.localeCompare(b));
  const pid = new Map(participants.map((name, i) => [name, `P${i}`]));
  const lines = ["sequenceDiagram"];
  for (const name of participants) lines.push(`  participant ${pid.get(name)} as ${name}`);
  for (const chain of chains) {
    for (let i = 0; i < chain.length - 1; i++) {
      const callee = chain[i + 1];
      lines.push(`  ${pid.get(chain[i])}->>${pid.get(callee)}: ${shortName(callee)}()`);
    }
  }
  if (lines.length === 1) lines.push("  Note over P0: no resolved call chains in the stored graph");
  return ["```mermaid", ...lines, "```"].join("\n");
}

function shortName(qualified: string): string {
  const last = qualified.split(".").pop() ?? qualified;
  return last.split("<")[0];
}

/**
 * Every node and edge label must exist in the stored graph. Returns the
 * problems; an empty list means the diagram is grounded.
 */
export function validateDiagram(template: string, body: string, structure: Structure, subsystems: Subsystem[]): string[] {
  const problems: string[] = [];
  const dirs = new Set(subsystems.map((sub) => sub.dir));
  const symbolNames = new Set(structure.symbols.map((sym) => sym.name));

  if (template === "diagram-architecture" || template === "diagram-data-flow") {
    for (const match of body.matchAll(/\["([^"]+)"\]/g)) {
      const label = match[1];
      if (label !== "(root)" && !dirs.has(label)) problems.push(`node "${label}" is not a stored subsystem`);
    }
    if (template === "diagram-data-flow") {
      for (const match of body.matchAll(/-- "([^"]+) ×/g)) {
        if (!MERMAID_KINDS.has(match[1])) problems.push(`edge kind "${match[1]}" is not a stored kind`);
      }
    }
  } else if (template === "diagram-sequence") {
    for (const match of body.matchAll(/participant \S+ as (.+)/g)) {
      if (!symbolNames.has(match[1].trim())) problems.push(`participant "${match[1]}" is not a stored symbol`);
    }
    for (const match of body.matchAll(/->>\S+: (\w+)\(\)/g)) {
      // The message is a stored symbol's short name; check it prefixes some symbol.
      const short = match[1];
      if (![...symbolNames].some((name) => shortName(name) === short)) problems.push(`call "${short}()" does not resolve to a stored symbol`);
    }
  }
  return problems;
}
