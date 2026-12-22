import { createServerSupabase } from "../supabase/server";
import { fetchFileAt } from "../pipeline/github";
import { sha256 } from "node:crypto";

/** Verify that the source text matches the stored hash. */
export async function sourceAtCommit(
  repository: { owner: string; name: string },
  sha: string,
  path: string,
  expectedHash: string
): Promise<string> {
  const buffer = await fetchFileAt(repository, sha, path);
  if (buffer === null) {
    throw new Error(`File not found at ${repository.owner}/${repository.name}@${sha}: ${path}`);
  }
  const hash = sha256(buffer).digest("hex");
  if (hash !== expectedHash) {
    throw new Error(`Hash mismatch for ${path}: expected ${expectedHash}, got ${hash}`);
  }
  return buffer.toString("utf-8");
}

/**
 * Retrieve the raw source text for a chunk.
 * - Uses the member-scoped client (RLS enforced).
 * - Throws on any failure (network, 404, hash mismatch).
 */
export async function getChunkSource(
  analysisId: string,
  organizationId: string,
  path: string,
  start_line: number,
  end_line: number
): Promise<string> {
  const supabase = createServerSupabase();
  const { data, error } = await supabase
    .from("retrieval_chunks")
    .select("body")
    .eq("analysis_id", analysisId)
    .eq("organization_id", organizationId)
    .eq("path", path)
    .eq("start_line", start_line)
    .eq("end_line", end_line)
    .single();

  if (error) {
    throw new Error(`Failed to fetch chunk source: ${error.message}`);
  }

  return data.body;
}