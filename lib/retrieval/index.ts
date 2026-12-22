import type { SupabaseClient } from "@supabase/supabase-js";

import type { ParseResult, Selection } from "../parser/index.ts";
import type { Database, Json } from "../supabase/database.types.ts";
import { buildChunks } from "./chunks.ts";

type Db = SupabaseClient<Database>;

/**
 * Build the retrieval index for a freshly stored analysis. `selection` carries
 * the walked files with their contents; `result` carries the parsed symbols.
 * The writer RPC replaces the analysis' chunks wholesale, so a re-run can't
 * leave chunks from two source versions behind.
 *
 * One call, not 500-row batches: the RPC deletes the analysis' existing chunks
 * on every invocation before inserting, so a second batch would erase the
 * first. The payload stays bounded because chunks are a fraction of the source
 * size, and repositories large enough to strain it hit the 100 MB ingestion
 * limit first.
 */
export async function indexAnalysis(
  db: Db,
  target: { id: string; organizationId: string },
  selection: Selection,
  result: ParseResult,
): Promise<number> {
  const contents = new Map<string, string>(
    selection.walk.candidates.map((file) => [file.path, file.content]),
  );
  const chunks = buildChunks(selection.walk.candidates, result.analysis.symbols, contents);

  const inserted = await db.rpc("replace_retrieval_chunks", {
    p_analysis_id: target.id,
    p_chunks: chunks as unknown as Json,
  });
  if (inserted.error) throw new Error(`Indexing retrieval chunks failed: ${inserted.error.message}`);
  return inserted.data;
}
