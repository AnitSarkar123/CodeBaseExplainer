import type { Args } from "../validate.ts";
import { allowFields, intArg, repoPathArg, stringArg } from "../validate.ts";
import { NotFoundError, PAGE_DEFAULT, PAGE_MAX, ToolUnavailableError } from "../result.ts";
import { success, type ToolSuccess } from "../result.ts";
import { ToolContext } from "../context.ts";

// get_repository_metadata / get_git_history / list_routes / find_tests: the
// small lookups. Commit messages come from GitHub and are repository content —
// they ride the envelope's untrusted notice like everything else.

export async function getRepositoryMetadata(ctx: ToolContext, args: Args): Promise<ToolSuccess<Record<string, unknown>>> {
  allowFields(args, ["timeoutMs"]);
  const { repository, commitSha, status } = await ctx.analysis();
  const count = async (table: "files" | "edges" | "routes" | "symbols"): Promise<number> => {
    // head:true never transfers rows; the column list only has to exist on the
    // table, and "path" exists on files but not on edges, routes or symbols.
    const { error, count } = await ctx.db.from(table).select("*", { count: "exact", head: true }).eq("analysis_id", ctx.analysisId);
    if (error) throw new ToolUnavailableError(`counting ${table} failed: ${error.message}`);
    return count ?? 0;
  };
  return success("get_repository_metadata", {
    repository,
    commit: commitSha,
    analysisStatus: status,
    files: await count("files"),
    edges: await count("edges"),
    routes: await count("routes"),
    symbols: await count("symbols"),
  });
}

export type Commit = { sha: string; message: string; author: string | null; date: string | null };

export async function getGitHistory(ctx: ToolContext, args: Args, signal: AbortSignal): Promise<ToolSuccess<{ commits: Commit[] }>> {
  allowFields(args, ["limit", "cursor", "timeoutMs"]);
  const limit = intArg(args, "limit", { min: 1, max: 100, optional: true, default: 30 });
  const cursor = intArg(args, "cursor", { min: 0, max: 10_000, optional: true, default: 0 });
  const { repository, commitSha } = await ctx.analysis();
  const url = `https://api.github.com/repos/${repository.owner}/${repository.name}/commits?sha=${encodeURIComponent(commitSha)}&per_page=${limit}&page=${cursor + 1}`;
  const response = await fetch(url, {
    headers: githubReadHeaders(),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (response.status === 404) throw new NotFoundError(`the repository ${repository.owner}/${repository.name} is not reachable`);
  if (!response.ok) throw new ToolUnavailableError(`GitHub answered ${response.status} for the commit list`);
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new ToolUnavailableError("GitHub returned an unexpected commit list");
  const commits = payload.flatMap((entry): Commit[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const sha = typeof record.sha === "string" ? record.sha : null;
    const commit = typeof record.commit === "object" && record.commit !== null ? (record.commit as Record<string, unknown>) : null;
    const message = typeof commit?.message === "string" ? commit.message.slice(0, 500) : null;
    const author = typeof commit?.author === "object" && commit.author !== null ? (commit.author as Record<string, unknown>) : null;
    if (sha === null || message === null) return [];
    return [{
      sha,
      message,
      author: typeof author?.name === "string" ? author.name : null,
      date: typeof author?.date === "string" ? author.date : null,
    }];
  });
  return success("get_git_history", { commits }, { truncated: commits.length === limit, nextCursor: commits.length === limit ? cursor + limit : null });
}

// The token stays server-side, as with every other GitHub read in the app.
function githubReadHeaders(): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "cartograph" };
  const token = process.env["GITHUB_TOKEN"];
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

// The routes table stores the method, the route path and the line — the
// parser's pattern is the path here.
export async function listRoutes(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: { path: string; method: string; line: number }[] }>> {
  allowFields(args, ["limit", "cursor", "timeoutMs"]);
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const cursor = intArg(args, "cursor", { min: 0, max: 100_000, optional: true, default: 0 });
  const { data, error } = await ctx.db
    .from("routes")
    .select("path,method,line")
    .eq("analysis_id", ctx.analysisId)
    .order("path")
    .order("line")
    .range(cursor, cursor + limit);
  if (error) throw new ToolUnavailableError(`the route list could not be read: ${error.message}`);
  const more = (data ?? []).length === limit;
  return success("list_routes", { items: data ?? [] }, { truncated: more, nextCursor: more ? cursor + limit : null });
}

// file_roles keys on file_id and has no analysis_id, so the test files come
// in two bounded reads: the test role rows, then their files.
export async function findTests(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: { path: string; lines: number | null }[] }>> {
  allowFields(args, ["pathPrefix", "limit", "cursor", "timeoutMs"]);
  const prefix = repoPathArg(args, "pathPrefix", { optional: true });
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: PAGE_DEFAULT });
  const cursor = intArg(args, "cursor", { min: 0, max: 1_000_000, optional: true, default: 0 });
  const roles = await ctx.db
    .from("file_roles")
    .select("file_id")
    .eq("role", "test")
    .range(cursor, cursor + limit);
  if (roles.error) throw new ToolUnavailableError(`the test list could not be read: ${roles.error.message}`);
  const ids = (roles.data ?? []).map((row) => row.file_id);
  if (ids.length === 0) return success("find_tests", { items: [] }, { nextCursor: null });
  let filesQuery = ctx.db.from("files").select("path,lines").in("id", ids);
  if (prefix !== undefined) filesQuery = filesQuery.like("path", `${prefix}%`);
  const { data, error } = await filesQuery;
  if (error) throw new ToolUnavailableError(`the test files could not be read: ${error.message}`);
  const items = (data ?? []).sort((a, b) => a.path.localeCompare(b.path));
  const more = ids.length === limit;
  return success("find_tests", { items }, { truncated: more, nextCursor: more ? cursor + limit : null });
}

// search_wiki: full-text over the generated wiki document. The document is
// one row, so the search walks its paragraphs and returns the ones that match,
// with the file citations each paragraph carries.
export async function searchWiki(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: { excerpt: string; citations: string[]; section?: string }[] }>> {
  allowFields(args, ["query", "limit", "timeoutMs"]);
  const query = stringArg(args, "query", { max: 256 })!.toLowerCase();
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: 20 });
  const { data, error } = await ctx.db
    .from("wiki_sections")
    .select("section_path, title, body")
    .eq("analysis_id", ctx.analysisId)
    .limit(80);
  if (error) throw new ToolUnavailableError("the wiki could not be read: " + error.message);
  const newline = String.fromCharCode(10);
  const items: { excerpt: string; citations: string[]; section?: string }[] = [];
  for (const section of data ?? []) {
    const marker = new RegExp(String.fromCharCode(92) + "[[(?:file|symbol):([^" + String.fromCharCode(93) + "]+)" + String.fromCharCode(92) + String.fromCharCode(93) + String.fromCharCode(92) + String.fromCharCode(93) + "]", "g");
    const paragraphs = typeof section.body === "string" ? section.body.split(newline + newline) : [];
    for (const paragraph of paragraphs) {
      if (!paragraph.toLowerCase().includes(query)) continue;
      const citations = [...paragraph.matchAll(marker)].map((match) => match[1]);
      items.push({ excerpt: paragraph.slice(0, 600), citations: [...new Set(citations)], section: section.title });
      if (items.length >= limit) return success("search_wiki", { items });
    }
  }
  return success("search_wiki", { items });
}

export async function searchLessons(ctx: ToolContext, args: Args): Promise<ToolSuccess<{ items: { lessonId: string; title: string; subject: string; status: string; summary: string }[] }>> {
  allowFields(args, ["query", "limit", "timeoutMs"]);
  const raw = stringArg(args, "query", { max: 256, optional: true }) ?? "";
  const query = raw.toLowerCase();
  const limit = intArg(args, "limit", { min: 1, max: PAGE_MAX, optional: true, default: 10 });
  const { data, error } = await ctx.db
    .from("course_lessons")
    .select("lesson_id, status, content")
    .eq("analysis_id", ctx.analysisId)
    .order("position", { ascending: true })
    .limit(60);
  if (error) throw new ToolUnavailableError("the lessons could not be read: " + error.message);
  const items: { lessonId: string; title: string; subject: string; status: string; summary: string }[] = [];
  for (const row of data ?? []) {
    const content = typeof row.content === "object" && row.content !== null && !Array.isArray(row.content)
      ? (row.content as Record<string, unknown>)
      : null;
    const title = typeof content?.title === "string" ? content.title : "";
    const subject = typeof content?.subject === "string" ? content.subject : "";
    const summary = typeof content?.summary === "string" ? content.summary : "";
    if (query !== "" && !(title + " " + subject + " " + summary + " " + row.lesson_id).toLowerCase().includes(query)) continue;
    items.push({ lessonId: row.lesson_id, title: title || row.lesson_id, subject, status: row.status, summary });
    if (items.length >= limit) break;
  }
  return success("search_lessons", { items });
}

