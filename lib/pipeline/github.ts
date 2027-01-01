import { Readable, Transform } from "node:stream";
import { x as extract } from "tar";
import { readEnvTrimmed } from "../ai/env.ts";

export type Repository = { owner: string; name: string };

// Past this the archive isn't downloaded at all. There's no queue or worker to
// hand a huge repository to, so the limit is stated rather than engineered round.
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
export const MAX_EXTRACTED_BYTES = 250 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRIES = 20_000;
export const MAX_DECOMPRESSION_RATIO = 100;

export type RepositoryMetadata = {
  estimatedSizeBytes: number;
  defaultBranch: string;
  isFork: boolean;
  archived: boolean;
};
export type RepositoryRef = { name: string; kind: "branch" | "tag" | "commit" };

// A hung request would otherwise hold the run in its stage until it goes stale.
// The archive's limit covers streaming the whole body, so it's far longer.
const API_TIMEOUT_MS = 15_000;
const ARCHIVE_TIMEOUT_MS = 5 * 60_000;

// The message is written for the person who pasted the URL, and is what the
// failed row shows.
export class PipelineError extends Error {
  override name = "PipelineError";
}

const NAME = /^[A-Za-z0-9_.-]+$/;

// Accepts what people paste: a github.com URL (with or without scheme, .git,
// or a trailing /tree/...), or owner/name. Lowercased because GitHub names are
// case-insensitive, and one repository must be one row however it's typed.
export function parseRepositoryUrl(input: string): Repository {
  const trimmed = input.trim();
  const bare = trimmed.match(/^([^/\s]+)\/([^/\s]+)$/);
  let owner: string | undefined;
  let name: string | undefined;
  if (bare && !bare[1].includes(".")) {
    [, owner, name] = bare;
  } else {
    let url: URL;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      throw new PipelineError(`"${trimmed}" isn't a GitHub repository URL`);
    }
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") {
      throw new PipelineError(`Only github.com repositories can be analysed, not ${url.hostname}`);
    }
    [owner, name] = url.pathname.split("/").filter(Boolean);
  }
  name = name?.replace(/\.git$/, "");
  if (!owner || !name || !NAME.test(owner) || !NAME.test(name)) {
    throw new PipelineError(`"${trimmed}" doesn't name a repository; expected github.com/owner/name`);
  }
  return { owner: owner.toLowerCase(), name: name.toLowerCase() };
}

// The commit is resolved first and the archive fetched at exactly that commit,
// so the recorded sha is the code that was parsed, not whatever HEAD became
// while the download ran. Unauthenticated: no token is asked for or stored.
export async function resolveHeadCommit({ owner, name }: Repository): Promise<string> {
  return resolveRefCommit({ owner, name }, "HEAD");
}

export async function resolveRefCommit(repository: Repository, ref: string): Promise<string> {
  const { owner, name } = repository;
  const response = await withTimeout(`Asking GitHub for ${owner}/${name} at ${ref}`, API_TIMEOUT_MS, () =>
    fetch(`https://api.github.com/repos/${owner}/${name}/commits/${encodeURIComponent(ref)}`, {
      headers: githubHeaders("application/vnd.github.sha"),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    }),
  );
  if (response.ok) {
    const sha = (await withTimeout(`Asking GitHub for ${owner}/${name}'s latest commit`, API_TIMEOUT_MS, () => response.text())).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new PipelineError(`GitHub returned an unexpected commit for ${owner}/${name}`);
    return sha;
  }
  if (response.status === 404) {
    throw new PipelineError(`${owner}/${name} doesn't exist on GitHub, or it isn't public`);
  }
  if (response.status === 409 || response.status === 422) {
    throw new PipelineError(`${owner}/${name} has no commits to analyse`);
  }
  if ((response.status === 403 || response.status === 429) && response.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const when = Number.isFinite(reset) ? ` until ${new Date(reset * 1000).toISOString()}` : "";
    throw new PipelineError(`GitHub's unauthenticated rate limit is used up${when}`);
  }
  throw new PipelineError(`GitHub answered ${response.status} when asked for ${owner}/${name}'s latest commit`);
}

export async function estimateRepository(repository: Repository): Promise<RepositoryMetadata> {
  const { owner, name } = repository;
  const response = await withTimeout(`Estimating ${owner}/${name}`, API_TIMEOUT_MS, () =>
    fetch(`https://api.github.com/repos/${owner}/${name}`, {
      headers: githubHeaders("application/vnd.github+json"),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    }),
  );
  if (!response.ok) throw githubResponseError(response, `Estimating ${owner}/${name}`);
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null) throw new PipelineError(`GitHub returned invalid metadata for ${owner}/${name}`);
  const record = body as Record<string, unknown>;
  const sizeKb = typeof record.size === "number" ? record.size : 0;
  const defaultBranch = typeof record.default_branch === "string" ? record.default_branch : "HEAD";
  return {
    estimatedSizeBytes: sizeKb * 1024,
    defaultBranch,
    isFork: record.fork === true,
    archived: record.archived === true,
  };
}

// One file's bytes at one commit, or null when the file isn't there at that
// commit. raw.githubusercontent.com serves the committed bytes, so their
// sha256 is comparable with the hash the parser stored.
export async function fetchFileAt({ owner, name }: Repository, sha: string, filePath: string, signal?: AbortSignal): Promise<Buffer | null> {
  const what = `Fetching ${filePath} from ${owner}/${name} at ${sha.slice(0, 7)}`;
  const encoded = filePath.split("/").map(encodeURIComponent).join("/");
  const response = await withTimeout(what, API_TIMEOUT_MS, () =>
    fetch(`https://raw.githubusercontent.com/${owner}/${name}/${sha}/${encoded}`, {
      headers: githubHeaders("application/vnd.github.raw"),
      // The caller's signal (a tool deadline, a cancelled request) joins the
      // per-call timeout, so either can stop the fetch.
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]) : AbortSignal.timeout(API_TIMEOUT_MS),
    }),
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new PipelineError(`${what} failed: GitHub answered ${response.status}`);
  return Buffer.from(await withTimeout(what, API_TIMEOUT_MS, () => response.arrayBuffer()));
}

import { ANALYSIS_LIMITS, type AnalysisLimits } from "./limits.ts";

export type ArchiveLimits = Pick<AnalysisLimits, "maxArchiveBytes" | "maxExtractedBytes" | "maxArchiveEntries" | "excludedDirs">;

// Streams the archive straight into the directory, dropping GitHub's
// "<owner>-<name>-<sha>/" wrapper folder. tar refuses absolute paths and "..",
// so nothing lands outside it.
export async function downloadArchive(
  { owner, name }: Repository,
  sha: string,
  directory: string,
  options: { limits?: ArchiveLimits } = {},
): Promise<number> {
  const limits = options.limits ?? ANALYSIS_LIMITS.standard;
  const excluded = new Set(limits.excludedDirs.map((dir) => dir.toLowerCase()));
  const what = `Downloading the archive for ${owner}/${name}`;
  // One signal for the request and the body, so the limit is on the whole download.
  const signal = AbortSignal.timeout(ARCHIVE_TIMEOUT_MS);
  const response = await withTimeout(what, ARCHIVE_TIMEOUT_MS, () =>
    fetch(`https://codeload.github.com/${owner}/${name}/tar.gz/${sha}`, { headers: githubHeaders("application/vnd.github+json"), signal }),
  );
  if (!response.ok || !response.body) {
    throw new PipelineError(`Downloading the archive for ${owner}/${name} failed: GitHub answered ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (declared > limits.maxArchiveBytes) throw tooLarge(owner, name);

  // content-length isn't always sent, so the limit is enforced on the bytes too.
  let received = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.byteLength;
      done(received > limits.maxArchiveBytes ? tooLarge(owner, name) : null, chunk);
    },
  });
  const body = response.body;
  let extractedBytes = 0;
  let entryCount = 0;
  // tar 8 takes the archive as an input stream on the options object.
  const input = Readable.from(chunks(body)).pipe(limit);
  await withTimeout(what, ARCHIVE_TIMEOUT_MS, () => extract({
      cwd: directory,
      input,
      strip: 1,
      strict: true,
      preservePaths: false,
      maxDecompressionRatio: MAX_DECOMPRESSION_RATIO,
      filter(entryPath, entry) {
        if (entryPath.startsWith("/") || entryPath.includes("../") || entryPath.includes("\\\\")) {
          throw new PipelineError(`${owner}/${name}'s archive contains an unsafe path`);
        }
        const type = "type" in entry ? entry.type : undefined;
        if (type && type !== "File" && type !== "Directory" && type !== "OldFile") return false;
        entryCount++;
        if (entryCount > limits.maxArchiveEntries) {
          throw new PipelineError(`${owner}/${name}'s archive has over ${limits.maxArchiveEntries.toLocaleString("en-US")} entries`);
        }
        // Large-repository mode skips vendored / generated trees before they
        // touch disk, so the extracted-byte budget goes to real source.
        if (excluded.size > 0) {
          const parts = entryPath.split("/").slice(1, -1);
          if (parts.some((part) => excluded.has(part.toLowerCase()))) return false;
        }
        const size = "size" in entry && typeof entry.size === "number" ? entry.size : 0;
        if (type !== "Directory") {
          extractedBytes += size;
          if (extractedBytes > limits.maxExtractedBytes) {
            throw new PipelineError(`${owner}/${name}'s extracted archive is over ${limits.maxExtractedBytes / 1024 / 1024} MB`);
          }
        }
        return true;
      },
    }));
  return received;
}

// An aborted fetch throws a bare "TimeoutError"; the failed row should say what timed out.
async function withTimeout<T>(what: string, ms: number, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new PipelineError(`${what} took longer than ${ms / 1000} seconds, so it was stopped`, { cause: error });
    }
    throw error;
  }
}

// Read through the reader rather than Readable.fromWeb: the app's DOM types
// and Node's stream types disagree about the body, and this needs no cast.
async function* chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

function tooLarge(owner: string, name: string): PipelineError {
  return new PipelineError(`${owner}/${name}'s archive is over ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB, the most this can analyse`);
}

function githubHeaders(accept: string): Record<string, string> {
  const token = readEnvTrimmed("GITHUB_TOKEN");
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": "cartograph",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function githubResponseError(response: Response, what: string): PipelineError {
  if (response.status === 403 || response.status === 429) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const when = Number.isFinite(reset) ? ` until ${new Date(reset * 1000).toISOString()}` : "";
    return new PipelineError(`GitHub's API rate limit was reached${when} while ${what.toLowerCase()}`);
  }
  if (response.status === 404) return new PipelineError(`${what} failed: repository not found or not public`);
  return new PipelineError(`${what} failed: GitHub answered ${response.status}`);
}
