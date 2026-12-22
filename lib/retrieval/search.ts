import { createServerSupabase } from "../supabase/server";
import { fetchFileAt } from "../pipeline/github";
import { sha256 } from "node:crypto";

/** Simple FTS query – uses plain tsvector `search` column. */
export async function searchAnalysis(
  db: ReturnType<typeof createServerSupabase>,
  analysisId: string,
  organizationId: string,
  query: string
): Promise<SearchResult[]> {
  const supabase = createServerSupabase();

  // 1. FTS search on chunks
  const ftsResult = await supabase
    .from("retrieval_chunks")
    .select("*")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .ilike("search", `%${query}%`);

  if (ftsError) throw ftsError;

  // 2. Exact identifier search on symbols
  const exactResult = await supabase
    .from("symbols")
    .select("*")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .ilike("name", query)
    .or("ilike", `ilike(${query})`);

  // 3. Path search – substring match on file path
  const pathResult = await supabase
    .from("files")
    .select("*")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .ilike("path", `%${query}%`);

  // 4. Documentation search – on doc_comment
  const docResult = await supabase
    .from("files")
    .select("*")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .ilike("doc_comment", `%${query}%`);

  // 5. Graph expansion – get top 10 hits from any source, then follow edges.
  const topHits = await supabase
    .from("retrieval_chunks")
    .select("*")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .order("ts_rank", { ascending: false })
    .limit(10);

  // 6. Combine all sources into a flat list of SearchResult candidates.
  const candidates: SearchResult[] = [];

  // FTS chunks
  for (const row of ftsResult.data ?? []) {
    candidates.push({
      path: row.path,
      start_line: row.start_line,
      end_line: row.end_line,
      symbol_name: row.symbol_name,
      symbol_kind: row.symbol_kind,
      content_hash: row.content_hash,
      token_estimate: row.token_estimate,
      score: 1, // placeholder – will be ranked later
    });
  }

  // Exact identifier symbols
  for (const row of exactResult.data ?? []) {
    candidates.push({
      path: row.path,
      start_line: row.start_line,
      end_line: row.end_line,
      symbol_name: row.name,
      symbol_kind: row.kind,
      content_hash: row.content_hash,
      token_estimate: row.token_estimate,
      score: 1,
    });
  }

  // Path search
  for (const row of pathResult.data ?? []) {
    candidates.push({
      path: row.path,
      start_line: row.start_line,
      end_line: row.end_line,
      symbol_name: null,
      symbol_kind: null,
      content_hash: row.content_hash,
      token_estimate: row.token_estimate,
      score: 1,
    });
  }

  // Documentation
  for (const row of docResult.data ?? []) {
    candidates.push({
      path: row.path,
      start_line: row.start_line,
      end_line: row.end_line,
      symbol_name: null,
      symbol_kind: null,
      content_hash: row.content_hash,
      token_estimate: row.token_estimate,
      score: 1,
    });
  }

  // 7. Return raw candidates – ranking happens in the UI layer.
  return candidates;
}