import type { Args } from "../validate.ts";
import { allowFields, intArg, repoPathArg, stringArg } from "../validate.ts";
import {
  EDGE_READ_CAP,
  FILE_READ_CAP,
  NotFoundError,
  PAGE_DEFAULT,
  PAGE_MAX,
  TRAVERSAL_MAX_DEPTH,
  TRAVERSAL_MAX_NODES,
  ToolUnavailableError,
} from "../result.ts";
import { success, type ToolSuccess } from "../result.ts";
import { ToolContext } from "../context.ts";
import { adjacency, reach, type Adjacency } from "../../graph/reach.ts";
import { categoryOf, categoryLabel, countByCategory } from "../../graph/categories.ts";

// get_dependencies / get_dependents / find_callers / find_callees /
// trace_possible_call_path / get_blast_radius / get_module_graph /
// get_repository_architecture: the graph half. Every walk runs over stored
// edges, bounded twice over: the table reads stop at their caps, and the walk
// itself stops at the depth and node caps. Truncation is stated, never hidden.

// File ids per .in() filter: small enough to keep the request line short.
const ROLE_CHUNK = 100;

export type LoadedGraph = {
  paths: string[];
  fileIds: string[];
  pathById: Map<string, string>;
  adjacency: Adjacency;
  filesTruncated: boolean;
  edgesTruncated: boolean;
};

// Two reads, both capped. The file map turns stored file ids into the paths
// the graph algorithms and the UI already speak.
export async function loadGraph(ctx: ToolContext): Promise<LoadedGraph> {
  const [files, edges] = await Promise.all([
    ctx.db.from("files").select("id,path").eq("analysis_id", ctx.analysisId).order("path").limit(FILE_READ_CAP),
    ctx.db.from("edges").select("source_file_id,target_file_id").eq("analysis_id", ctx.analysisId).limit(EDGE_READ_CAP),
  ]);
  if (files.error) throw new ToolUnavailableError(`the file list could not be read: ${files.error.message}`);
  if (edges.error) throw new ToolUnavailableError(`the edge list could not be read: ${edges.error.message}`);
  const pathById = new Map<string, string>();
  const paths: string[] = [];
  for (const row of files.data ?? []) {
    pathById.set(row.id, row.path);
    paths.push(row.path);
  }
  // Edges whose endpoints fell outside the file cap cannot be placed, so they
  // count as truncation rather than being silently dropped.
  const pathEdges = (edges.data ?? []).flatMap((row) => {
    const source = pathById.get(row.source_file_id);
    const target = pathById.get(row.target_file_id);
    return source && target ? [{ source, target }] : [];
  });
  return {
    paths,
    fileIds: [...pathById.keys()],
    pathById,
    adjacency: adjacency(pathEdges),
    filesTruncated: (files.data ?? []).length === FILE_READ_CAP,
    edgesTruncated: (edges.data ?? []).length === EDGE_READ_CAP || pathEdges.length < (edges.data ?? []).length,
  };
}

export type ReachResult = { start: string; depth: number; steps: string[][]; beyond: number; truncated: boolean };

// Pure: caps applied after the walk so tests can pin the behaviour.
export function capReach(start: string, depth: number, walked: { steps: string[][]; beyond: number }): ReachResult {
  let shown = 0;
  const steps: string[][] = [];
  let truncated = false;
  for (const step of walked.steps) {
    const room = TRAVERSAL_MAX_NODES - shown;
    if (room <= 0) {
      truncated = true;
      break;
    }
    if (step.length > room) {
      steps.push(step.slice(0, room));
      truncated = true;
      break;
    }
    steps.push(step);
    shown += step.length;
  }
  return { start, depth, steps, beyond: walked.beyond, truncated: truncated || walked.beyond > 0 };
}

async function walk(ctx: ToolContext, args: Args, direction: "dependencies" | "dependents", tool: string): Promise<ToolSuccess<ReachResult>> {
  allowFields(args, ["path", "depth", "timeoutMs"]);
  const path = repoPathArg(args, "path")!;
  const depth = intArg(args, "depth", { min: 1, max: TRAVERSAL_MAX_DEPTH, optional: true, default: 2 });
  const graph = await loadGraph(ctx);
  if (!graph.paths.includes(path)) {
    throw new NotFoundError(`${path} is not a file of this analysis`);
  }
  const walked = reach(graph.adjacency, path, direction, depth);
  const result = capReach(path, depth, walked);
  return success(tool, result, {
    truncated: result.truncated || graph.filesTruncated || graph.edgesTruncated,
  });
}

export async function getDependencies(ctx: ToolContext, args: Args): Promise<ToolSuccess<ReachResult>> {
  return walk(ctx, args, "dependencies", "get_dependencies");
}

export async function getDependents(ctx: ToolContext, args: Args): Promise<ToolSuccess<ReachResult>> {
  return walk(ctx, args, "dependents", "get_dependents");
}

export async function getBlastRadius(ctx: ToolContext, args: Args): Promise<ToolSuccess<ReachResult>> {
  // The blast radius is the dependents walk: what imports this file, at any
  // depth the caller allows.
  return walk(ctx, args, "dependents", "get_blast_radius");
}

export type CallEdge = { from: string; to: string; status: string; path: string; line: number | null };

// Call relationships, capped. `possible` edges are kept and labelled: the
// parser resolved what it could, and the rest stays visible as weaker.
export async function loadCallEdges(ctx: ToolContext, cap = EDGE_READ_CAP): Promise<{ edges: CallEdge[]; truncated: boolean }> {
  const { data, error } = await ctx.db
    .from("relationships")
    .select("from_qualified_name,to_qualified_name,resolution_status,source_range,file:files(path)")
    .eq("kind", "call")
    .eq("analysis_id", ctx.analysisId)
    .limit(cap);
  if (error) throw new ToolUnavailableError(`the call graph could not be read: ${error.message}`);
  const edges = (data ?? []).map((row) => {
    const file = Array.isArray(row.file) ? row.file[0] : row.file;
    const range = typeof row.source_range === "object" && row.source_range !== null ? row.source_range as { start?: unknown } : {};
    return {
      from: row.from_qualified_name,
      to: row.to_qualified_name ?? "",
      status: row.resolution_status,
      path: file?.path ?? "",
      line: typeof range.start === "number" ? range.start : null,
    };
  });
  return { edges, truncated: edges.length === cap };
}

export async function findCallers(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ symbol: string; items: CallEdge[] }>> {
  allowFields(args, ["symbol", "limit", "timeoutMs"]);
  const symbol = stringArg(args, "symbol", { max: 512 })!;
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const { edges, truncated } = await loadCallEdges(ctx);
  const matching = edges.filter((edge) => edge.to === symbol);
  // callEdgesIndexed goes out with every answer: zero here means the index
  // holds no call edges, not that nothing calls the symbol.
  return success("find_callers", { symbol, callEdgesIndexed: edges.length, items: matching.slice(0, limit) }, { truncated: truncated || matching.length > limit });
}

export async function findCallees(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ symbol: string; items: CallEdge[] }>> {
  allowFields(args, ["symbol", "limit", "timeoutMs"]);
  const symbol = stringArg(args, "symbol", { max: 512 })!;
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const { edges, truncated } = await loadCallEdges(ctx);
  const matching = edges.filter((edge) => edge.from === symbol);
  return success("find_callees", { symbol, callEdgesIndexed: edges.length, items: matching.slice(0, limit) }, { truncated: truncated || matching.length > limit });
}

// Pure breadth-first search over qualified-name call edges. Unresolved edges
// are traversable but marked in the path, so a possible chain never reads as a
// proven one.
export function traceCallPath(
  edges: readonly CallEdge[],
  from: string,
  to: string,
  maxDepth: number,
  maxNodes: number,
): { found: boolean; paths: { nodes: { symbol: string; status: string }[] }[]; visited: number; truncated: boolean } {
  const outgoing = new Map<string, CallEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.from);
    if (list) list.push(edge);
    else outgoing.set(edge.from, [edge]);
  }
  const visited = new Set<string>([from]);
  let frontier: { symbol: string; status: string; path: { symbol: string; status: string }[] }[] = [
    { symbol: from, status: "start", path: [{ symbol: from, status: "start" }] },
  ];
  const found: { nodes: { symbol: string; status: string }[] }[] = [];
  let truncated = false;
  for (let depth = 0; frontier.length > 0 && depth < maxDepth; depth++) {
    const next: typeof frontier = [];
    for (const current of frontier) {
      for (const edge of outgoing.get(current.symbol) ?? []) {
        if (visited.size >= maxNodes) truncated = true;
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        const node = { symbol: edge.to, status: edge.status };
        const path = [...current.path, node];
        if (edge.to === to) {
          found.push({ nodes: path });
          if (found.length >= 3) return { found: true, paths: found, visited: visited.size, truncated };
        } else {
          next.push({ symbol: edge.to, status: edge.status, path });
        }
      }
    }
    frontier = next;
  }
  return { found: found.length > 0, paths: found, visited: visited.size, truncated };
}

export async function tracePossibleCallPath(ctx: ToolContext, args: Args): Promise<ToolSuccess<ReturnType<typeof traceCallPath>>> {
  allowFields(args, ["from", "to", "maxDepth", "timeoutMs"]);
  const from = stringArg(args, "from", { max: 512 })!;
  const to = stringArg(args, "to", { max: 512 })!;
  const maxDepth = intArg(args, "maxDepth", { min: 1, max: TRAVERSAL_MAX_DEPTH, optional: true, default: 4 });
  const { edges, truncated } = await loadCallEdges(ctx);
  const traced = traceCallPath(edges, from, to, maxDepth, TRAVERSAL_MAX_NODES);
  // An absent chain stays absent: found=false with the edges that were tried.
  return success("trace_possible_call_path", { ...traced, from, to, callEdgesIndexed: edges.length }, { truncated: truncated || traced.truncated });
}

// Pure: folds file-level edges into module-level (top-directory) edges.
export function aggregateModuleGraph(
  paths: readonly string[],
  edges: readonly { source: string; target: string }[],
  maxNodes: number,
): { nodes: { module: string; files: number }[]; edges: { from: string; to: string; count: number }[]; truncated: boolean } {
  const moduleOf = new Map<string, string>();
  const fileCount = new Map<string, number>();
  for (const path of paths) {
    const moduleName = path.includes("/") ? path.split("/")[0] : ".";
    moduleOf.set(path, moduleName);
    fileCount.set(moduleName, (fileCount.get(moduleName) ?? 0) + 1);
  }
  const pairCount = new Map<string, number>();
  for (const edge of edges) {
    const from = moduleOf.get(edge.source);
    const to = moduleOf.get(edge.target);
    if (!from || !to || from === to) continue;
    const key = `${from}→${to}`;
    pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
  }
  const nodes = [...fileCount.entries()]
    .map(([moduleName, files]) => ({ module: moduleName, files }))
    .sort((a, b) => b.files - a.files || a.module.localeCompare(b.module));
  const truncated = nodes.length > maxNodes;
  const kept = new Set(nodes.slice(0, maxNodes).map((node) => node.module));
  const moduleEdges = [...pairCount.entries()]
    .map(([key, count]) => {
      const [from, to] = key.split("→");
      return { from, to, count };
    })
    .filter((edge) => kept.has(edge.from) && kept.has(edge.to))
    .sort((a, b) => b.count - a.count);
  return { nodes: nodes.slice(0, maxNodes), edges: moduleEdges, truncated: truncated || moduleEdges.length > maxNodes };
}

export async function getModuleGraph(ctx: ToolContext, args: Args): Promise<ToolSuccess<ReturnType<typeof aggregateModuleGraph>>> {
  allowFields(args, ["maxNodes", "timeoutMs"]);
  const maxNodes = intArg(args, "maxNodes", { min: 5, max: PAGE_MAX, optional: true, default: 50 });
  const graph = await loadGraph(ctx);
  const pathEdges = graph.paths.length === 0 ? [] : moduleEdgesFromAdjacency(graph);
  const aggregated = aggregateModuleGraph(graph.paths, pathEdges, maxNodes);
  return success("get_module_graph", aggregated, { truncated: aggregated.truncated || graph.filesTruncated || graph.edgesTruncated });
}

function moduleEdgesFromAdjacency(graph: LoadedGraph): { source: string; target: string }[] {
  const out: { source: string; target: string }[] = [];
  for (const [source, targets] of graph.adjacency.imports) {
    for (const target of targets) out.push({ source, target });
  }
  return out;
}

export async function getRepositoryArchitecture(ctx: ToolContext, args: Args): Promise<ToolSuccess<Record<string, unknown>>> {
  allowFields(args, ["timeoutMs"]);
  const graph = await loadGraph(ctx);
  const categories = countByCategory(graph.paths).map((entry) => ({ ...entry, label: categoryLabel(entry.category) }));
  // One .in() with every file id would put hundreds of UUIDs on the request
  // line, and the gateway refuses oversize request lines. Chunk it.
  const roleRows: { role: string; file_id: string }[] = [];
  for (let i = 0; i < Math.max(graph.fileIds.length, 1); i += ROLE_CHUNK) {
    const chunk = graph.fileIds.slice(i, i + ROLE_CHUNK);
    const roles = await ctx.db
      .from("file_roles")
      .select("role,file_id")
      .in("file_id", chunk.length === 0 ? ["00000000-0000-0000-0000-000000000000"] : chunk)
      .limit(EDGE_READ_CAP);
    if (roles.error) throw new ToolUnavailableError(`the role list could not be read: ${roles.error.message}`);
    roleRows.push(...(roles.data ?? []));
  }
  const roles = { data: roleRows };
  const roleCounts = new Map<string, number>();
  for (const row of roles.data ?? []) roleCounts.set(row.role, (roleCounts.get(row.role) ?? 0) + 1);
  const { data: analysis } = await ctx.db.from("analyses").select("detected_projects").eq("id", ctx.analysisId).maybeSingle();
  return success("get_repository_architecture", {
    filesByCategory: categories,
    filesByRole: [...roleCounts.entries()].map(([role, count]) => ({ role, count })).sort((a, b) => a.role.localeCompare(b.role)),
    projects: (analysis?.detected_projects ?? null) as unknown,
    rolesTruncated: (roles.data ?? []).length === EDGE_READ_CAP,
  }, { truncated: graph.filesTruncated || graph.edgesTruncated });
}

// categoryOf is re-exported so the architecture test can use the same rule the
// tool applies without reaching into lib/graph from two directions.
export const categoryFor = (path: string): string => categoryOf(path);
