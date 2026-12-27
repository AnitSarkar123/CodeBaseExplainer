import type { SupabaseClient } from "@supabase/supabase-js";
import type { Coverage, ParseResult } from "../parser/index.ts";
import type { Database, Json } from "../supabase/database.types.ts";

type Db = SupabaseClient<Database>;

// Each request stays well inside PostgREST's statement timeout. Chunks aren't
// one transaction, but nothing reads as complete until the final update, and a
// failure part-way marks the run failed.
const FILE_CHUNK = 1000;
const EDGE_CHUNK = 2000;
const ROLE_CHUNK = 2000;
const ROUTE_CHUNK = 2000;
const SYMBOL_CHUNK = 500;
const RELATIONSHIP_CHUNK = 500;

// The skipped-file list lives in the files table; storing it twice would let
// the two disagree.
export type StoredCoverage = Omit<Coverage, "files"> & { files: Omit<Coverage["files"], "skippedFiles"> };

export type IngestionDiff = {
  changed: string[];
  unchanged: string[];
  deleted: string[];
};

export async function storeResult(
  db: Db,
  analysis: { id: string; organizationId: string },
  result: ParseResult,
): Promise<IngestionDiff> {
  const previous = await db
    .from("files")
    .select("path, hash")
    .eq("analysis_id", analysis.id)
    .is("skip_reason", null);
  if (previous.error) throw new Error(`Reading the previous run failed: ${previous.error.message}`);
  const previousHashes = new Map<string, string>();
  for (const file of previous.data ?? []) {
    if (file.hash !== null) previousHashes.set(file.path, file.hash);
  }
  const nextHashes = new Map(result.files.map((file) => [file.path, file.hash]));
  const diff: IngestionDiff = {
    changed: result.files.filter((file) => previousHashes.get(file.path) !== file.hash).map((file) => file.path),
    unchanged: result.files.filter((file) => previousHashes.get(file.path) === file.hash).map((file) => file.path),
    deleted: [...previousHashes.keys()].filter((filePath) => !nextHashes.has(filePath)),
  };
  // A re-run replaces what the last run stored; edges go with their files.
  const cleared = await db.from("files").delete().eq("analysis_id", analysis.id);
  if (cleared.error) throw new Error(`Clearing the previous run's files failed: ${cleared.error.message}`);

  const rows: Database["public"]["Tables"]["files"]["Insert"][] = [
    ...result.files.map((f) => ({
      organization_id: analysis.organizationId,
      analysis_id: analysis.id,
      path: f.path,
      module: f.module,
      lines: f.lines,
      bytes: f.bytes,
      hash: f.hash,
      fan_in: f.fanIn,
      fan_out: f.fanOut,
      reached_by: f.reachedBy,
      exports: f.exports,
    })),
    ...result.coverage.files.skippedFiles.map((f) => ({
      organization_id: analysis.organizationId,
      analysis_id: analysis.id,
      path: f.path,
      skip_reason: f.reason,
      skip_detail: f.detail,
    })),
  ];
  for (let i = 0; i < rows.length; i += FILE_CHUNK) {
    const { error } = await db.from("files").insert(rows.slice(i, i + FILE_CHUNK));
    if (error) throw new Error(`Storing files failed: ${error.message}`);
  }

  // Ends are matched to stored files by path in the database, which refuses
  // the whole chunk if any edge doesn't match.
  const edges = result.edges.map((e) => ({
    source: e.source,
    target: e.target,
    kind: e.kind,
    specifier: e.specifier,
    type_only: e.typeOnly,
    line: e.line,
  }));
  for (let i = 0; i < edges.length; i += EDGE_CHUNK) {
    const { error } = await db.rpc("insert_edges", { p_analysis_id: analysis.id, p_edges: edges.slice(i, i + EDGE_CHUNK) });
    if (error) throw new Error(`Storing edges failed: ${error.message}`);
  }

  // Roles and routes go with their files too, and are matched to them by path the same way.
  const roles = result.files.flatMap((f) => (f.role === null ? [] : [{ path: f.path, role: f.role }]));
  for (let i = 0; i < roles.length; i += ROLE_CHUNK) {
    const { error } = await db.rpc("insert_file_roles", { p_analysis_id: analysis.id, p_roles: roles.slice(i, i + ROLE_CHUNK) });
    if (error) throw new Error(`Storing roles failed: ${error.message}`);
  }
  for (let i = 0; i < result.routes.length; i += ROUTE_CHUNK) {
    const { error } = await db.rpc("insert_routes", { p_analysis_id: analysis.id, p_routes: result.routes.slice(i, i + ROUTE_CHUNK) });
    if (error) throw new Error(`Storing routes failed: ${error.message}`);
  }

  // Symbols and relationships are matched to stored files by path, same as edges/routes/roles.
  // One row per (file, qualified_name) is the schema's rule, and the parser can
  // legitimately emit a qualified name twice in one file — an overload's
  // declaration plus its implementation, a re-export beside its origin. First
  // occurrence wins; the duplicates are counted, not hidden.
  const seenSymbols = new Set<string>();
  let duplicateSymbols = 0;
  const symbolRows = [];
  for (const s of result.analysis.symbols) {
    const key = `${s.filePath}\u0000${s.qualifiedName}`;
    if (seenSymbols.has(key)) {
      duplicateSymbols++;
      continue;
    }
    seenSymbols.add(key);
    symbolRows.push({
      file: s.filePath,
      kind: s.kind,
      language: s.language,
      qualified_name: s.qualifiedName,
      name: s.name,
      source_range: { start: s.location.line, end: s.location.endLine ?? s.location.line },
      exported: s.exported,
      evidence: s.evidence,
      signature: s.signature ?? null,
      doc_comment: s.docComment ?? null,
      metadata: (s.metadata ?? {}) as Json,
    });
  }
  if (duplicateSymbols > 0) console.log(`store: merged ${duplicateSymbols} duplicate qualified name(s) into their first declaration`);
  const symbols: Json = symbolRows;
  for (let i = 0; i < symbols.length; i += SYMBOL_CHUNK) {
    const { error } = await db.rpc("insert_symbols", { p_analysis_id: analysis.id, p_symbols: symbols.slice(i, i + SYMBOL_CHUNK) });
    if (error) throw new Error(`Storing symbols failed: ${error.message}`);
  }

  const relationships: Json = result.analysis.relationships.map((r) => ({
    file: r.filePath,
    kind: r.kind,
    language: r.language,
    from_kind: r.fromKind,
    from_qualified_name: r.from,
    to_kind: r.toKind,
    to_qualified_name: r.to,
    source_range: { start: r.location.line, end: r.location.endLine ?? r.location.line },
    resolution_status: r.status,
    evidence: r.evidence,
    metadata: (r.metadata ?? {}) as Json,
  }));
  for (let i = 0; i < relationships.length; i += RELATIONSHIP_CHUNK) {
    const { error } = await db.rpc("insert_relationships", { p_analysis_id: analysis.id, p_relationships: relationships.slice(i, i + RELATIONSHIP_CHUNK) });
    if (error) throw new Error(`Storing relationships failed: ${error.message}`);
  }

  return diff;
}

export function storedCoverage(coverage: Coverage): Json {
  const { found, parsed, skipped, excludedDirectories } = coverage.files;
  const stored: StoredCoverage = { ...coverage, files: { found, parsed, skipped, excludedDirectories } };
  return stored;
}
