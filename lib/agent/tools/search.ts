import type { Args } from "../validate.ts";
import { allowFields, intArg, repoPathArg, stringArg } from "../validate.ts";
import { NotFoundError, PAGE_DEFAULT, PAGE_MAX, ToolUnavailableError } from "../result.ts";
import { ToolContext } from "../context.ts";
import { success, type ToolSuccess } from "../result.ts";
import { pgQuote, searchAnalysis } from "../../retrieval/search.ts";
import type { SearchResult } from "../../retrieval/rank.ts";
import { readVerifiedRange } from "./files.ts";

// search_code / search_symbols / get_symbol_definition / find_references: the
// lookup half of the tool layer. Every row comes back with the file path, line
// range and (where it exists) the hash the index holds, so an answer built on
// these can point at source.

export async function searchCode(ctx: ToolContext, args: Args, signal: AbortSignal): Promise<ToolSuccess<{ query: string; results: SearchResult[] }>> {
  allowFields(args, ["query", "limit", "timeoutMs"]);
  const query = stringArg(args, "query", { max: 256 })!;
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: 20 });
  const ranked = await searchAnalysis(ctx.db, ctx.analysisId, query, signal);
  const results = ranked.slice(0, limit);
  return success("search_code", { query, results }, { truncated: ranked.length > limit });
}

export type SymbolHit = {
  name: string;
  qualifiedName: string;
  kind: string;
  language: string;
  path: string;
  startLine: number | null;
  endLine: number | null;
  exported: boolean;
  hasDocComment: boolean;
};

// Pure row mapping, so the shape is pinned by a test without a database.
export function toSymbolHit(row: {
  name: string;
  qualified_name: string;
  kind: string;
  language: string;
  exported: boolean;
  doc_comment: string | null;
  source_range: unknown;
  file: { path: string } | { path: string }[] | null;
}): SymbolHit {
  const file = Array.isArray(row.file) ? row.file[0] : row.file;
  const range = typeof row.source_range === "object" && row.source_range !== null
    ? row.source_range as { start?: unknown; end?: unknown }
    : {};
  return {
    name: row.name,
    qualifiedName: row.qualified_name,
    kind: row.kind,
    language: row.language,
    path: file?.path ?? "",
    startLine: typeof range.start === "number" ? range.start : null,
    endLine: typeof range.end === "number" ? range.end : null,
    exported: row.exported,
    hasDocComment: row.doc_comment !== null,
  };
}

const SYMBOL_SELECT = "name,qualified_name,kind,language,exported,doc_comment,source_range,file:files(path)";

// The file outline: every symbol stored for one file, ordered by line.
export async function listSymbols(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: SymbolHit[] }>> {
  allowFields(args, ["path", "limit", "timeoutMs"]);
  const path = repoPathArg(args, "path")!;
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_MAX });
  const file = await ctx.db.from("files").select("id").eq("analysis_id", ctx.analysisId).eq("path", path).maybeSingle();
  if (file.error) throw new ToolUnavailableError("the file lookup failed: " + file.error.message);
  if (!file.data) throw new NotFoundError("the file " + path + " is not part of this analysis");
  const { data, error } = await ctx.db
    .from("symbols")
    .select(SYMBOL_SELECT)
    .eq("analysis_id", ctx.analysisId)
    .eq("file_id", file.data.id)
    .limit(limit);
  if (error) throw new ToolUnavailableError("the symbol list failed: " + error.message);
  const items = (data ?? []).map(toSymbolHit).sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0));
  return success("list_symbols", { items }, { truncated: items.length === limit });
}

export async function searchSymbols(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: SymbolHit[] }>> {
  allowFields(args, ["query", "limit", "cursor", "timeoutMs"]);
  const query = stringArg(args, "query", { max: 256 })!;
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const cursor = intArg(args, "cursor", { min: 0, max: 1_000_000, optional: true, default: 0 });
  const { data, error } = await ctx.db
    .from("symbols")
    .select(SYMBOL_SELECT)
    .ilike("name", `%${query.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`)
    .eq("analysis_id", ctx.analysisId)
    .order("qualified_name")
    .range(cursor, cursor + limit);
  if (error) throw new ToolUnavailableError(`the symbol search failed: ${error.message}`);
  const items = (data ?? []).map(toSymbolHit);
  const more = items.length === limit;
  return success("search_symbols", { items }, { truncated: more, nextCursor: more ? cursor + limit : null });
}

export async function getSymbolDefinition(ctx: ToolContext, args: Args, signal: AbortSignal): Promise<ToolSuccess<{ candidates: SymbolHit[]; source: unknown }>> {
  allowFields(args, ["qualifiedName", "name", "path", "timeoutMs"]);
  const qualifiedName = stringArg(args, "qualifiedName", { max: 512, optional: true });
  const name = stringArg(args, "name", { max: 256, optional: true });
  const path = stringArg(args, "path", { max: 512, optional: true });
  if (!qualifiedName && !(name && path)) {
    throw new NotFoundError("give either qualifiedName, or name together with path");
  }
  let query = ctx.db.from("symbols").select(SYMBOL_SELECT).eq("analysis_id", ctx.analysisId);
  if (qualifiedName !== undefined) {
    query = query.eq("qualified_name", qualifiedName);
  } else {
    // The (name, path) form resolves the file first: symbols key on file_id.
    const file = await ctx.db.from("files").select("id").eq("analysis_id", ctx.analysisId).eq("path", path!).maybeSingle();
    if (file.error) throw new ToolUnavailableError(`the file lookup failed: ${file.error.message}`);
    if (!file.data) throw new NotFoundError(`the file ${path} is not part of this analysis`);
    query = query.eq("name", name!).eq("file_id", file.data.id);
  }
  const { data, error } = await query;
  if (error) throw new ToolUnavailableError(`the symbol lookup failed: ${error.message}`);
  const rows = data ?? [];
  if (rows.length === 0) throw new NotFoundError("no symbol by that name in this analysis");
  const candidates = rows.map(toSymbolHit);
  // One definition is quoted with source; several are returned as candidates
  // and the agent picks — a guess between two definitions is exactly the
  // failure mode this layer exists to prevent.
  if (rows.length > 1) {
    return success("get_symbol_definition", { candidates, source: null }, { truncated: false });
  }
  const hit = candidates[0];
  if (hit.startLine === null || hit.path === "") {
    return success("get_symbol_definition", { candidates, source: null }, { truncated: false });
  }
  const source = await readVerifiedRange(ctx, hit.path, hit.startLine, hit.endLine ?? hit.startLine, signal);
  return success("get_symbol_definition", { candidates, source: source.data }, { truncated: source.truncated });
}

export type ReferenceHit = {
  kind: string;
  status: string;
  from: string;
  to: string | null;
  language: string;
  path: string;
  line: number | null;
  evidence: string;
};

export function toReferenceHit(row: {
  kind: string;
  resolution_status: string;
  from_qualified_name: string;
  to_qualified_name: string | null;
  language: string;
  source_range: unknown;
  evidence: string;
  file: { path: string } | { path: string }[] | null;
}): ReferenceHit {
  const file = Array.isArray(row.file) ? row.file[0] : row.file;
  const range = typeof row.source_range === "object" && row.source_range !== null ? row.source_range as { start?: unknown } : {};
  return {
    kind: row.kind,
    status: row.resolution_status,
    from: row.from_qualified_name,
    to: row.to_qualified_name,
    language: row.language,
    path: file?.path ?? "",
    line: typeof range.start === "number" ? range.start : null,
    evidence: row.evidence,
  };
}

export async function findReferences(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: ReferenceHit[] }>> {
  allowFields(args, ["symbol", "limit", "cursor", "timeoutMs"]);
  const symbol = stringArg(args, "symbol", { max: 512 })!;
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const cursor = intArg(args, "cursor", { min: 0, max: 1_000_000, optional: true, default: 0 });
  const { data, error } = await ctx.db
    .from("relationships")
    .select(`kind,resolution_status,from_qualified_name,to_qualified_name,language,source_range,evidence,file:files(path)`)
    .or(`to_qualified_name.eq.${pgQuote(symbol)},from_qualified_name.eq.${pgQuote(symbol)}`)
    .eq("analysis_id", ctx.analysisId)
    .order("from_qualified_name")
    .range(cursor, cursor + limit);
  if (error) throw new ToolUnavailableError(`the reference search failed: ${error.message}`);
  const items = (data ?? []).map(toReferenceHit);
  const more = items.length === limit;
  return success("find_references", { items }, { truncated: more, nextCursor: more ? cursor + limit : null });
}
