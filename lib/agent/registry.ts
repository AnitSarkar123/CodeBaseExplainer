import type { ToolResult } from "./result.ts";
import { failure, runTool } from "./result.ts";
import { plainObject } from "./validate.ts";
import type { ToolContext } from "./context.ts";
import { getDirectoryTree, listFiles, readFile, readSourceRange } from "./tools/files.ts";
import { getRepositoryMetadata, getGitHistory, listRoutes, findTests, searchWiki, searchLessons } from "./tools/meta.ts";
import { findReferences, getSymbolDefinition, listSymbols, searchCode, searchSymbols } from "./tools/search.ts";
import {
  getBlastRadius,
  getDependencies,
  getDependents,
  getModuleGraph,
  getRepositoryArchitecture,
  findCallees,
  findCallers,
  tracePossibleCallPath,
} from "./tools/graph.ts";

// The tool registry. One place decides what the agent can do; every tool is
// read-only by construction — none of them writes, executes or reaches past
// the one analysis bound into the ToolContext.

export type ToolDefinition = {
  name: string;
  description: string;
  /** True for every tool here; the test asserts it stays that way. */
  readonly: true;
  /** The arguments this tool accepts. The model's schema advertises exactly these. */
  fields: readonly string[];
  run: (ctx: ToolContext, args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolResult<unknown>>;
};

function define(
  name: string,
  description: string,
  fields: readonly string[],
  run: (ctx: ToolContext, args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolResult<unknown>>,
): ToolDefinition {
  return { name, description, readonly: true, fields, run };
}

// Every tool runs through runTool: one deadline, one error mapping, one
// envelope — no matter how the tool itself is shaped.
const bound = (
  name: string,
  description: string,
  fields: readonly string[],
  run: (ctx: ToolContext, args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolResult<unknown>>,
): ToolDefinition =>
  define(name, description, fields, (ctx, args, signal) =>
    runTool(name, (inner) => run(ctx, args, inner), { signal, timeoutMs: plainObject(args).timeoutMs }),
  );

export const TOOLS: readonly ToolDefinition[] = [
  bound("list_files", "List analyzed files with paths, modules and line counts, optionally under a path prefix.", ["pathPrefix", "limit", "cursor"], (ctx, args) => listFiles(ctx, args)),
  bound("get_directory_tree", "The analyzed file list as a bounded directory tree.", ["maxDepth", "maxEntries"], getDirectoryTree),
  bound("read_file", "Read the head or a window of one analyzed file, hash-verified against the analysed commit.", ["path", "startLine", "maxLines"], readFile),
  bound("read_source_range", "Read a line range of one analyzed file, hash-verified against the analysed commit.", ["path", "startLine", "endLine"], readSourceRange),
  bound("get_repository_metadata", "Repository, commit, analysis status and stored row counts.", [], getRepositoryMetadata),
  bound("get_git_history", "Recent commits of the analyzed repository from GitHub, newest first.", ["limit", "cursor"], getGitHistory),
  bound("search_code", "Ranked full-text search over the indexed chunks of this analysis.", ["query", "limit", "cursor"], searchCode),
  bound("search_symbols", "Substring search over the symbols the parser stored.", ["query", "limit", "cursor"], searchSymbols),
  bound("list_symbols", "Every symbol the parser stored in one file, ordered by line.", ["path", "limit"], listSymbols),
  bound("get_symbol_definition", "One symbol's definition with its hash-verified source; several candidates when ambiguous.", ["qualifiedName", "name", "path"], getSymbolDefinition),
  bound("find_references", "Stored relationships touching a qualified symbol name, both directions.", ["symbol", "limit"], findReferences),
  bound("get_dependencies", "What a file imports, out to a bounded depth.", ["path", "depth"], getDependencies),
  bound("get_dependents", "What imports a file, out to a bounded depth.", ["path", "depth"], getDependents),
  bound("find_callers", "Indexed call edges pointing at a qualified symbol name.", ["symbol", "limit"], findCallers),
  bound("find_callees", "Indexed call edges leaving a qualified symbol name.", ["symbol", "limit"], findCallees),
  bound("trace_possible_call_path", "Up to three bounded call paths between two qualified symbols; absent stays absent.", ["from", "to", "maxDepth"], tracePossibleCallPath),
  bound("get_blast_radius", "Everything that transitively imports a file, out to a bounded depth.", ["path", "depth"], getBlastRadius),
  bound("get_module_graph", "File edges folded into top-level modules, bounded by node count.", ["maxNodes"], getModuleGraph),
  bound("get_repository_architecture", "File counts by category and role, plus the projects the analysis detected.", [], getRepositoryArchitecture),
  bound("list_routes", "HTTP routes the parser stored, with file, method and line.", ["limit", "cursor"], listRoutes),
  bound("find_tests", "Files the parser role-tagged as tests, optionally under a path prefix.", ["pathPrefix", "limit", "cursor"], findTests),
  bound("search_wiki", "Full-text search over the generated wiki sections, returning cited paragraphs.", ["query", "limit"], searchWiki),
  bound("search_lessons", "The generated Visual Learn lessons for this analysis: ids, titles, subjects and status.", ["query", "limit"], searchLessons),
];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/**
 * Runs one tool by name against a context bound to a single analysis. Tool
 * arguments come from model output — untrusted — so they are re-parsed as a
 * plain object here and validated inside each tool; nothing about the caller's
 * types is trusted.
 */
export async function callTool(
  name: string,
  ctx: ToolContext,
  args: unknown,
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolResult<unknown>> {
  const tool = BY_NAME.get(name);
  if (!tool) {
    return failure(`unknown:${name}`, { code: "not-found", message: `no tool named ${name}` });
  }
  return tool.run(ctx, plainObject(args), signal);
}

export function toolNames(): string[] {
  return TOOLS.map((tool) => tool.name);
}
