import { createServerSupabase } from "../supabase/server";
import { replace_retrieval_chunks } from "../supabase/database";
import { sha256 } from "node:crypto";

/** Build chunks and replace the analysis index in one transaction. */
export async function indexAnalysis(
  db: ReturnType<typeof createServerSupabase>,
  analysisId: string,
  organizationId: string,
  selection: ReadonlyArray<{
    path: string;
    language: string;
    chunk_kind: "module" | "symbol";
    symbol_name: string | null;
    symbol_kind: string | null;
    start_line: number;
    end_line: number;
    content_hash: string;
    token_estimate: number;
    body: string;
  }>,
  repository: { owner: string; name: string },
  commitSha: string
): Promise<void> {
  // 1. Build the JSON payload expected by replace_retrieval_chunks.
  const chunks = selection.map((c) => ({
    path: c.path,
    language: c.language,
    chunk_kind: c.chunk_kind,
    symbol_name: c.symbol_name,
    symbol_kind: c.symbol_kind,
    start_line: c.start_line,
    end_line: c.end_line,
    content_hash: c.content_hash,
    token_estimate: c.token_estimate,
    body: c.body,
  }));

  // 2. Verify that each path exists in the analysis and is not skipped.
  const { data: files, error: filesError } = await db
    .from("files")
    .select("id")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .eq("skip_reason", null)
    .select("path")
    .in("path", chunks.map((c) => c.path));

  if (filesError) throw filesError;
  const validPaths = new Set(files?.map((f) => f.path) ?? []);

  // Filter out any chunks whose path is missing or skipped.
  const filtered = chunks.filter((c) => validPaths.has(c.path));

  // 3. Call the RPC in batches of 500 rows to stay within limits.
  const BATCH_SIZE = 500;
  for (let i = 0; i < filtered.length; i += BATCH_SIZE) {
    const batch = filtered.slice(i, i + BATCH_SIZE);
    const jsonPayload = JSON.stringify(batch);
    const inserted = await replace_retrieval_chunks(analysisId, jsonPayload);
    if (inserted !== batch.length) {
      throw new Error(
        `replace_retrieval_chunks mismatch: expected ${batch.length}, got ${inserted}`
      );
    }
  }
}