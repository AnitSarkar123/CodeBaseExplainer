import type { WikiInput } from "../ai/prompts.ts";
import type { Db } from "../agent/context.ts";

// Assembles the wiki prompt's input from what the analysis stored. Every
// number here is a stored row count; nothing is estimated, and what the
// repository does not have (routes, call edges) is an empty list, not a guess.

const SYMBOL_CAP = 400;
const CALL_CAP = 800;

export async function buildWikiInput(db: Db, analysisId: string): Promise<WikiInput & { organizationId: string }> {
  const [analysis, files, edges, routes, symbols, calls] = await Promise.all([
    db.from("analyses").select("organization_id, projects(repo_owner, repo_name), commit_sha").eq("id", analysisId).maybeSingle(),
    db.from("files").select("path,fan_in,fan_out,lines").eq("analysis_id", analysisId).limit(5_000),
    db.from("edges").select("source:files!edges_source_file_id_organization_id_fkey(path),target:files!edges_target_file_id_organization_id_fkey(path),kind").eq("analysis_id", analysisId).limit(5_000),
    db.from("routes").select("path,method,line,file:files(path)").eq("analysis_id", analysisId).limit(1_000),
    db.from("symbols").select("name,kind,signature,file:files(path)").eq("analysis_id", analysisId).limit(SYMBOL_CAP),
    db.from("relationships").select("from_qualified_name,to_qualified_name,resolution_status").eq("analysis_id", analysisId).eq("kind", "call").eq("resolution_status", "resolved").limit(CALL_CAP),
  ]);
  for (const result of [analysis, files, edges, routes, symbols, calls]) {
    if (result.error) throw new Error(`building the wiki input failed: ${result.error.message}`);
  }
  if (!analysis.data || !analysis.data.commit_sha || typeof analysis.data.projects?.repo_owner !== "string") {
    throw new Error("the analysis is not complete enough to generate a wiki");
  }
  return {
    organizationId: analysis.data.organization_id,
    repository: { owner: analysis.data.projects.repo_owner, name: analysis.data.projects.repo_name },
    commitSha: analysis.data.commit_sha,
    analysisId,
    files: (files.data ?? []).map((row) => ({
      path: row.path,
      role: null,
      exports: [],
      fanIn: row.fan_in ?? 0,
      fanOut: row.fan_out ?? 0,
    })),
    edges: (edges.data ?? []).map((row) => ({ source: row.source?.path ?? "", target: row.target?.path ?? "", kind: row.kind as WikiInput["edges"][number]["kind"] })),
    routes: (routes.data ?? []).map((row) => ({ file: row.file?.path ?? "", method: row.method, pattern: row.path })),
    symbols: (symbols.data ?? []).map((row) => ({ name: row.name, kind: row.kind, file: row.file?.path ?? "", signature: row.signature ?? "" })),
    callGraph: (calls.data ?? []).map((row) => ({ caller: row.from_qualified_name, callee: row.to_qualified_name ?? "" })),
    // Cycles are absent in v1: findCycles wants parser-shaped files, and the
    // stored rows are not that. Stated absence, not a fabricated count.
    insights: {
      cycles: [],
      unimported: unimportedFiles(files.data ?? [], edges.data ?? []),
      heavilyImported: (files.data ?? [])
        .filter((row) => (row.fan_in ?? 0) >= 5)
        .sort((a, b) => (b.fan_in ?? 0) - (a.fan_in ?? 0))
        .slice(0, 10)
        .map((row) => ({ path: row.path, fanIn: row.fan_in ?? 0 })),
      longFiles: (files.data ?? [])
        .filter((row) => (row.lines ?? 0) > 1_000)
        .slice(0, 10)
        .map((row) => ({ path: row.path, lines: row.lines ?? 0 })),
    },
  };
}

function unimportedFiles(
  files: readonly { path: string }[],
  edges: readonly { source?: { path: string } | null; target?: { path: string } | null }[],
): string[] {
  const imported = new Set(edges.map((edge) => edge.target?.path).filter((path): path is string => typeof path === "string"));
  return files.filter((file) => !imported.has(file.path)).slice(0, 30).map((file) => file.path);
}
