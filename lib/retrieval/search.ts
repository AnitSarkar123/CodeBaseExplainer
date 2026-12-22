import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../supabase/database.types.ts";
import { rank, type SearchResult } from "./rank.ts";

type Db = SupabaseClient<Database>;

type ChunkRow = Database["public"]["Tables"]["retrieval_chunks"]["Row"];
type FileRow = Database["public"]["Tables"]["files"]["Row"];

// Bounded reads, not scans: a query that matches half the repository still
// returns a ranked handful, and every read names its columns and a limit.
const FTS_LIMIT = 50;
const SYMBOL_LIMIT = 50;
const PATH_LIMIT = 20;
const EDGE_LIMIT = 200;
// Graph expansion seeds: the strongest FTS matches spread one hop.
const SEED_LIMIT = 5;
const SYMBOL_CHUNK_LIMIT = 200;

// Importance is bounded to 0–4 so a hub file can't dominate the sum:
// log-scaled fan-in plus fan-out, capped, with a point for being exported.
function importance(fanIn: number, fanOut: number, exported: boolean): number {
  return Math.min(3, Math.log2(1 + fanIn + fanOut)) + (exported ? 1 : 0);
}

// PostgREST's `or=` values are quoted strings; double quotes inside are
// escaped by doubling.
export function pgQuote(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

// Keep %, _ and \ literal in an ilike pattern.
function likeLiteral(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

type HitKey = `${string}|${number}|${string}`;

function hitKey(path: string, startLine: number, symbolName: string | null): HitKey {
  return `${path}|${startLine}|${symbolName ?? ""}`;
}

// One candidate per chunk, whoever found it. Signals merge: a chunk the FTS
// read and the exact-identifier read both surfaced keeps the stronger lexical
// score and both flags.
type Candidate = {
  row: Pick<
    ChunkRow,
    "path" | "start_line" | "end_line" | "symbol_name" | "symbol_kind" | "content_hash" | "token_estimate"
  >;
  lexical: number;
  exact: boolean;
  pathMatch: boolean;
  graphHop: number;
  fanIn: number;
  fanOut: number;
  exported: boolean;
  doc: boolean;
};

function keyOf(candidate: Candidate): HitKey {
  return hitKey(candidate.row.path, candidate.row.start_line, candidate.row.symbol_name);
}

function addCandidate(candidates: Map<HitKey, Candidate>, next: Candidate): void {
  const existing = candidates.get(keyOf(next));
  if (!existing) {
    candidates.set(keyOf(next), next);
    return;
  }
  existing.lexical = Math.max(existing.lexical, next.lexical);
  existing.exact ||= next.exact;
  existing.pathMatch ||= next.pathMatch;
  existing.doc ||= next.doc;
  existing.exported ||= next.exported;
  // A chunk reached through a symbol lookup is anchored to that symbol, so the
  // merged candidate keeps the narrower (lower) hop count.
  existing.graphHop = Math.min(existing.graphHop, next.graphHop);
}

function sourceRange(row: { source_range: unknown }): { start: number; end: number } | null {
  if (
    typeof row.source_range === "object" &&
    row.source_range !== null &&
    "start" in row.source_range &&
    "end" in row.source_range &&
    typeof row.source_range.start === "number" &&
    typeof row.source_range.end === "number"
  ) {
    return { start: row.source_range.start, end: row.source_range.end };
  }
  return null;
}

/**
 * Search one analysis for a query term. Four independent reads — full-text over
 * `retrieval_chunks`, exact identifier over `symbols`, path substring over
 * `files`, documentation over `symbols.doc_comment` — plus one hop of graph
 * expansion over stored `edges` from the strongest full-text matches, then
 * everything is ranked together.
 *
 * Every read goes through the member-scoped client the caller passes in, so
 * organization authorization is the RLS policy; no `organization_id` filter
 * appears here.
 */
export async function searchAnalysis(
  db: Db,
  analysisId: string,
  query: string,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const term = query.trim();
  if (term === "") return [];

  const chunkColumns = "path,start_line,end_line,symbol_name,symbol_kind,content_hash,token_estimate" as const;

  // 1. Full-text over the chunk tsvector. PostgREST can't return ts_rank, so
  // the lexical signal decays by match order: the first hit is the strongest.
  const fts = await db
    .from("retrieval_chunks")
    .select(chunkColumns)
    .textSearch("search", term, { type: "plain", config: "simple" })
    .eq("analysis_id", analysisId)
    .limit(FTS_LIMIT).abortSignal(signal);
  if (fts.error) throw new Error(`Chunk search failed: ${fts.error.message}`);

  // 2. Exact identifier: a symbol whose name or qualified name is the term.
  const exact = await db
    .from("symbols")
    .select("qualified_name,name,kind,source_range,exported,doc_comment,file:files(path)")
    .or(`qualified_name.eq.${pgQuote(term)},name.eq.${pgQuote(term)}`)
    .eq("analysis_id", analysisId)
    .limit(SYMBOL_LIMIT).abortSignal(signal);
  if (exact.error) throw new Error(`Symbol search failed: ${exact.error.message}`);

  // 3. Documentation: symbols whose doc comment mentions the term.
  const docs = await db
    .from("symbols")
    .select("qualified_name,name,kind,source_range,exported,doc_comment,file:files(path)")
    .ilike("doc_comment", `%${likeLiteral(term)}%`)
    .eq("analysis_id", analysisId)
    .limit(SYMBOL_LIMIT).abortSignal(signal);
  if (docs.error) throw new Error(`Documentation search failed: ${docs.error.message}`);

  // 4. Path substring over stored files.
  const paths = await db
    .from("files")
    .select("path,fan_in,fan_out,lines")
    .ilike("path", `%${likeLiteral(term)}%`)
    .eq("analysis_id", analysisId)
    .is("skip_reason", null)
    .limit(PATH_LIMIT).abortSignal(signal);
  if (paths.error) throw new Error(`Path search failed: ${paths.error.message}`);

  const symbolRows = [...(exact.data ?? []), ...(docs.data ?? [])];
  const symbolFilePaths = [
    ...new Set(symbolRows.map((row) => (Array.isArray(row.file) ? row.file[0]?.path : row.file?.path)).filter((p): p is string => typeof p === "string")),
  ];
  const pathHitFiles = paths.data ?? [];
  const pathHitFilePaths = pathHitFiles.map((row) => row.path);

  // The module chunk stands in for a file-level hit, and every symbol hit maps
  // to its stored chunk for the hash and line range. One read each.
  const moduleChunkPaths = [...new Set([...pathHitFilePaths, ...symbolFilePaths])];
  const [moduleChunks, symbolChunks] = await Promise.all([
    moduleChunkPaths.length === 0
      ? Promise.resolve({ data: [], error: null })
      : db
          .from("retrieval_chunks")
          .select(chunkColumns)
          .eq("analysis_id", analysisId)
          .eq("chunk_kind", "module")
          .in("path", moduleChunkPaths)
          .limit(PATH_LIMIT + SYMBOL_LIMIT).abortSignal(signal),
    symbolFilePaths.length === 0
      ? Promise.resolve({ data: [], error: null })
      : db
          .from("retrieval_chunks")
          .select(chunkColumns)
          .eq("analysis_id", analysisId)
          .eq("chunk_kind", "symbol")
          .in("path", symbolFilePaths)
          .limit(SYMBOL_CHUNK_LIMIT).abortSignal(signal),
  ]);
  if (moduleChunks.error) throw new Error(`Module chunk lookup failed: ${moduleChunks.error.message}`);
  if (symbolChunks.error) throw new Error(`Symbol chunk lookup failed: ${symbolChunks.error.message}`);

  // File stats for every path a candidate touches: fan-in/fan-out feed the
  // importance signal.
  const statPaths = [
    ...new Set([...fts.data.map((row) => row.path), ...moduleChunkPaths]),
  ];
  const stats =
    statPaths.length === 0
      ? { data: [] as FileRow[], error: null }
      : await db
          .from("files")
          .select("path,fan_in,fan_out,lines")
          .eq("analysis_id", analysisId)
          .in("path", statPaths)
          .limit(FTS_LIMIT + PATH_LIMIT + SYMBOL_LIMIT).abortSignal(signal);
  if (stats.error) throw new Error(`File stats lookup failed: ${stats.error.message}`);
  const statsByPath = new Map((stats.data ?? []).map((row) => [row.path, row]));

  const candidates = new Map<HitKey, Candidate>();

  // FTS hits are the seeds: hop 0, lexical decaying by position.
  fts.data.forEach((row, index) => {
    const fileStats = statsByPath.get(row.path);
    addCandidate(candidates, {
      row,
      lexical: (fts.data.length - index) / fts.data.length,
      exact: row.symbol_name !== null && row.symbol_name === term,
      pathMatch: row.path.includes(term),
      graphHop: 0,
      fanIn: fileStats?.fan_in ?? 0,
      fanOut: fileStats?.fan_out ?? 0,
      exported: false,
      doc: false,
    });
  });

  // Symbol hits anchor to their stored chunk. A symbol whose chunk is missing
  // is skipped: absent beats approximate.
  const chunkBySymbol = new Map<string, (typeof symbolChunks.data)[number]>();
  for (const chunk of symbolChunks.data ?? []) {
    if (chunk.symbol_name !== null) chunkBySymbol.set(`${chunk.path}|${chunk.start_line}|${chunk.symbol_name}`, chunk);
  }
  for (const symbol of symbolRows) {
    const file = Array.isArray(symbol.file) ? symbol.file[0] : symbol.file;
    if (typeof file?.path !== "string") continue;
    const range = sourceRange(symbol);
    if (range === null) continue;
    const chunk = chunkBySymbol.get(`${file.path}|${range.start}|${symbol.name}`);
    if (!chunk) continue;
    const fileStats = statsByPath.get(file.path);
    addCandidate(candidates, {
      row: chunk,
      lexical: 0,
      exact: true,
      pathMatch: file.path.includes(term),
      graphHop: 0,
      fanIn: fileStats?.fan_in ?? 0,
      fanOut: fileStats?.fan_out ?? 0,
      exported: symbol.exported,
      doc: symbol.doc_comment !== null,
    });
  }

  // Path hits stand on their file's module chunk.
  const moduleByPath = new Map<string, (typeof moduleChunks.data)[number]>();
  for (const chunk of moduleChunks.data ?? []) moduleByPath.set(chunk.path, chunk);
  for (const file of pathHitFiles) {
    const chunk = moduleByPath.get(file.path);
    if (!chunk) continue;
    addCandidate(candidates, {
      row: chunk,
      lexical: 0,
      exact: false,
      pathMatch: true,
      graphHop: 0,
      fanIn: file.fan_in ?? 0,
      fanOut: file.fan_out ?? 0,
      exported: false,
      doc: false,
    });
  }

  // Graph expansion: one hop out from the strongest FTS seeds over stored
  // edges, contributing each neighbour's module chunk at hop 1.
  const seedPaths = [...new Set(fts.data.map((row) => row.path))].slice(0, SEED_LIMIT);
  if (seedPaths.length > 0) {
    const seedFiles = await db
      .from("files")
      .select("id,path")
      .eq("analysis_id", analysisId)
      .in("path", seedPaths)
      .limit(SEED_LIMIT).abortSignal(signal);
    if (seedFiles.error) throw new Error(`Seed file lookup failed: ${seedFiles.error.message}`);
    const seedIds = seedFiles.data.map((row) => row.id);

    const [outgoing, incoming] = await Promise.all([
      seedIds.length === 0
        ? Promise.resolve({ data: [], error: null })
        : db
            .from("edges")
            .select("source:files!edges_source_file_id_organization_id_fkey(path),target:files!edges_target_file_id_organization_id_fkey(path)")
            .in("source_file_id", seedIds)
            .limit(EDGE_LIMIT).abortSignal(signal),
      seedIds.length === 0
        ? Promise.resolve({ data: [], error: null })
        : db
            .from("edges")
            .select("source:files!edges_source_file_id_organization_id_fkey(path),target:files!edges_target_file_id_organization_id_fkey(path)")
            .in("target_file_id", seedIds)
            .limit(EDGE_LIMIT).abortSignal(signal),
    ]);
    if ( outgoing.error) throw new Error(`Edge expansion failed: ${outgoing.error.message}`);
    if (incoming.error) throw new Error(`Edge expansion failed: ${incoming.error.message}`);

    const seeds = new Set(seedPaths);
    const neighbourPaths = new Set<string>();
    for (const edge of [...(outgoing.data ?? []), ...(incoming.data ?? [])]) {
      const source = Array.isArray(edge.source) ? edge.source[0]?.path : edge.source?.path;
      const target = Array.isArray(edge.target) ? edge.target[0]?.path : edge.target?.path;
      if (typeof source === "string" && !seeds.has(source)) neighbourPaths.add(source);
      if (typeof target === "string" && !seeds.has(target)) neighbourPaths.add(target);
    }

    if (neighbourPaths.size > 0) {
      const list = [...neighbourPaths].slice(0, PATH_LIMIT);
      const [neighbourStats, neighbourChunks] = await Promise.all([
        db
          .from("files")
          .select("path,fan_in,fan_out,lines")
          .eq("analysis_id", analysisId)
          .in("path", list)
          .limit(PATH_LIMIT).abortSignal(signal),
        db
          .from("retrieval_chunks")
          .select(chunkColumns)
          .eq("analysis_id", analysisId)
          .eq("chunk_kind", "module")
          .in("path", list)
          .limit(PATH_LIMIT).abortSignal(signal),
      ]);
      if (neighbourStats.error) throw new Error(`Neighbour lookup failed: ${neighbourStats.error.message}`);
      if (neighbourChunks.error) throw new Error(`Neighbour chunk lookup failed: ${neighbourChunks.error.message}`);
      for (const chunk of neighbourChunks.data ?? []) {
        const fileStats = (neighbourStats.data ?? []).find((row) => row.path === chunk.path);
        addCandidate(candidates, {
          row: chunk,
          lexical: 0,
          exact: false,
          pathMatch: chunk.path.includes(term),
          graphHop: 1,
          fanIn: fileStats?.fan_in ?? 0,
          fanOut: fileStats?.fan_out ?? 0,
          exported: false,
          doc: false,
        });
      }
    }
  }

  return rank(
    [...candidates.values()].map((candidate) => ({
      path: candidate.row.path,
      start_line: candidate.row.start_line,
      end_line: candidate.row.end_line,
      symbol_name: candidate.row.symbol_name,
      symbol_kind: candidate.row.symbol_kind,
      content_hash: candidate.row.content_hash,
      token_estimate: candidate.row.token_estimate,
      lexical: candidate.lexical,
      exact: candidate.exact,
      pathMatch: candidate.pathMatch,
      graphHop: candidate.graphHop,
      importance: importance(candidate.fanIn, candidate.fanOut, candidate.exported),
      doc: candidate.doc,
    })),
  );
}
