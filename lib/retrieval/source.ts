import { createHash } from "node:crypto";

import { fetchFileAt, type Repository } from "../pipeline/github.ts";

/** Verify source text against the hash the index stored for it. */
export async function sourceAtCommit(
  repository: Repository,
  sha: string,
  path: string,
  expectedHash: string,
  // Injectable so tests can stand in for GitHub; production always uses the
  // real fetcher.
  fetchFile: (repository: Repository, sha: string, path: string, signal?: AbortSignal) => Promise<Buffer | null> = fetchFileAt,
  signal?: AbortSignal,
): Promise<string> {
  const buffer = await fetchFile(repository, sha, path, signal);
  if (buffer === null) {
    throw new Error(`Source not found: ${repository.owner}/${repository.name}@${sha.slice(0, 7)} ${path}`);
  }
  const text = buffer.toString("utf8");
  const hash = createHash("sha256").update(text).digest("hex");
  if (hash !== expectedHash) {
    // A chunk indexed from one version must never be quoted as another
    // version's code, so a mismatch is a hard error, not a warning.
    throw new Error(
      `Source changed since indexing: ${path} at ${sha.slice(0, 7)} hashes to ${hash}, the index holds ${expectedHash}`,
    );
  }
  return text;
}
