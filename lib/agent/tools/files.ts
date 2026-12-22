import type { Args } from "../validate.ts";
import { ArgumentError, allowFields, intArg, repoPathArg } from "../validate.ts";
import { NotFoundError, PAGE_DEFAULT, PAGE_MAX, SOURCE_MAX_BYTES, ToolUnavailableError } from "../result.ts";
import { success, type ToolSuccess } from "../result.ts";
import { ToolContext } from "../context.ts";
import { sourceAtCommit } from "../../retrieval/source.ts";
import { createHash } from "node:crypto";

type FileRow = { path: string; module: string; lines: number };

// list_files / get_directory_tree / read_file / read_source_range share this
// file because they are all windows over the same two sources: the stored file
// list and hash-verified source fetched at the analysed commit.

export async function listFiles(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: { path: string; module: string; lines: number }[] }>> {
  allowFields(args, ["pathPrefix", "limit", "cursor", "timeoutMs"]);
  const prefix = repoPathArg(args, "pathPrefix", { optional: true });
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const cursor = intArg(args, "cursor", { min: 0, max: 1_000_000, optional: true, default: 0 });
  let query = ctx.db.from("files").select("path,module,lines").eq("analysis_id", ctx.analysisId).order("path").range(cursor, cursor + limit);
  if (prefix !== undefined) query = query.like("path", `${prefix}%`);
  const { data, error } = await query;
  if (error) throw new ToolUnavailableError(`the file list could not be read: ${error.message}`);
  const rows = (data ?? []) as FileRow[];
  const more = rows.length === limit;
  return success("list_files", { items: rows.map((row) => ({ path: row.path, module: row.module, lines: row.lines })) }, {
    truncated: more,
    nextCursor: more ? cursor + limit : null,
  });
}

export type TreeEntry = { name: string; kind: "file" | "directory"; children?: TreeEntry[]; truncated?: boolean };

// Pure so tests can hammer it: folds sorted paths into a bounded tree. A
// directory cut off by depth or entry cap is marked, never silently empty.
export function buildTree(paths: readonly string[], maxDepth: number, maxEntries: number): { root: TreeEntry; truncated: boolean } {
  let truncated = false;
  let entries = 0;
  const root: TreeEntry = { name: ".", kind: "directory", children: [] };
  for (const path of paths) {
    const segments = path.split("/");
    if (segments.length > maxDepth) {
      truncated = true;
      continue;
    }
    let node = root;
    for (let depth = 0; depth < segments.length; depth++) {
      const isLeaf = depth === segments.length - 1;
      const name = segments[depth];
      node.children ??= [];
      let child = node.children.find((candidate) => candidate.name === name && (isLeaf ? candidate.kind === "file" : candidate.kind === "directory"));
      if (!child) {
        if (entries >= maxEntries) {
          truncated = true;
          break;
        }
        entries++;
        child = isLeaf ? { name, kind: "file" } : { name, kind: "directory", children: [] };
        node.children.push(child);
      }
      node = child;
    }
  }
  return { root, truncated };
}

export async function getDirectoryTree(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ root: TreeEntry }>> {
  allowFields(args, ["maxDepth", "maxEntries", "timeoutMs"]);
  const maxDepth = intArg(args, "maxDepth", { min: 1, max: 16, optional: true, default: 8 });
  const maxEntries = intArg(args, "maxEntries", { min: 10, max: PAGE_MAX, optional: true, default: PAGE_MAX });
  const { data, error } = await ctx.db.from("files").select("path").eq("analysis_id", ctx.analysisId).order("path").limit(FILE_READ_LIMIT);
  if (error) throw new ToolUnavailableError(`the file list could not be read: ${error.message}`);
  const paths = (data ?? []).map((row: { path: string }) => row.path);
  const tree = buildTree(paths, maxDepth, maxEntries);
  return success("get_directory_tree", { root: tree.root }, { truncated: tree.truncated });
}

const FILE_READ_LIMIT = 5_000;

async function indexedHash(ctx: ToolContext, path: string): Promise<string> {
  const { data, error } = await ctx.db.from("files").select("hash").eq("analysis_id", ctx.analysisId).eq("path", path).maybeSingle();
  if (error) throw new ToolUnavailableError(`the file index could not be read: ${error.message}`);
  if (!data || data.hash === null) throw new NotFoundError(`the file ${path} is not part of this analysis`);
  return data.hash;
}

// Reads the stored hash for the path, then re-fetches the text at the analysed
// commit and compares. A file the index never saw, or a hash that no longer
// matches, is a loud error — a stale file must never be quoted as current.
async function verifiedSource(ctx: ToolContext, path: string, signal: AbortSignal): Promise<string> {
  const { repository, commitSha } = await ctx.analysis();
  const hash = await indexedHash(ctx, path);
  return sourceAtCommit(repository, commitSha, path, hash, undefined, signal);
}

export type SourceLines = { path: string; startLine: number; endLine: number; lines: { line: number; text: string }[]; truncated: boolean };

// Pure: windowing over fetched text, so caps and offsets are testable without
// a network. A line longer than the byte budget still shows, cut short.
export function sliceLines(text: string, startLine: number, maxLines: number, maxBytes: number): { lines: { line: number; text: string }[]; truncated: boolean } {
  const all = text.split("\n");
  const lines: { line: number; text: string }[] = [];
  let bytes = 0;
  let truncated = false;
  for (let index = startLine - 1; index < all.length; index++) {
    const line = all[index] ?? "";
    const cost = Buffer.byteLength(line, "utf8") + 1;
    if (lines.length >= maxLines || bytes + cost > maxBytes) {
      // The first line always shows, cut to the byte budget — a window that
      // returns nothing because one line is long hides the file, not the line.
      if (lines.length === 0 && maxBytes > 0) {
        lines.push({ line: index + 1, text: Buffer.from(line, "utf8").subarray(0, maxBytes).toString("utf8") });
      }
      truncated = true;
      break;
    }
    lines.push({ line: index + 1, text: line });
    bytes += cost;
  }
  return { lines, truncated };
}

export async function readFile(ctx: ToolContext, args: Args, signal: AbortSignal): Promise<ToolSuccess<SourceLines>> {
  allowFields(args, ["path", "startLine", "maxLines", "timeoutMs"]);
  const path = repoPathArg(args, "path")!;
  const startLine = intArg(args, "startLine", { min: 1, max: 1_000_000, optional: true, default: 1 });
  const maxLines = intArg(args, "maxLines", { min: 1, max: 2_000, optional: true, default: 400 });
  const text = await verifiedSource(ctx, path, signal);
  const slice = sliceLines(text, startLine, maxLines, SOURCE_MAX_BYTES);
  const endLine = slice.lines.length === 0 ? startLine : slice.lines[slice.lines.length - 1].line;
  return success("read_file", { path, startLine, endLine, lines: slice.lines, truncated: slice.truncated || startLine > 1 });
}

export async function readVerifiedRange(ctx: ToolContext, path: string, startLine: number, endLine: number, signal: AbortSignal): Promise<ToolSuccess<SourceLines>> {
  if (endLine < startLine) throw new ArgumentError("endLine", "must not be before startLine");
  const capped = Math.min(endLine, startLine + 2_000 - 1);
  const text = await verifiedSource(ctx, path, signal);
  const slice = sliceLines(text, startLine, capped - startLine + 1, SOURCE_MAX_BYTES);
  return success("read_source_range", {
    path,
    startLine,
    endLine: slice.lines.length === 0 ? startLine : slice.lines[slice.lines.length - 1].line,
    lines: slice.lines,
    truncated: slice.truncated || capped < endLine,
  });
}

export async function readSourceRange(ctx: ToolContext, args: Args, signal: AbortSignal): Promise<ToolSuccess<SourceLines>> {
  allowFields(args, ["path", "startLine", "endLine", "timeoutMs"]);
  const path = repoPathArg(args, "path")!;
  const startLine = intArg(args, "startLine", { min: 1, max: 1_000_000 });
  const endLine = intArg(args, "endLine", { min: 1, max: 1_000_000 });
  return readVerifiedRange(ctx, path, startLine, endLine, signal);
}

// Re-exported so the registry can hash-verify without reaching into this
// module's internals; also used by tests that need the same hashing rule.
export const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");
