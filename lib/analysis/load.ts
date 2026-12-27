import type { SupabaseClient } from "@supabase/supabase-js";
import { validateParseResult } from "../parser/contract.ts";
import { SCHEMA_VERSION, type ParseResult } from "../parser/types.ts";
import { isModelRole, type ModelRole } from "../roles.ts";
import type { Database } from "../supabase/database.types.ts";

type Db = SupabaseClient<Database>;

// PostgREST returns at most this many rows per request, so larger analyses
// are read in pages. Bounded by the analysis itself, never open-ended.
const PAGE = 1000;

// Rebuilds a complete analysis from its rows and puts it back through the
// parser's contract, so what the map draws is checked the same way a parser
// output file was: an edge to a file that isn't there, or counts that don't
// add up, fail by field instead of drawing. Reads with the caller's client,
// so the policies decide whether any of it comes back.
//
// The Python detail columns hold the parser's own arrays, serialized at
// completion. A missing column (a row from before the migration) reads as
// absent, which the schema-version gate upstream turns into "outdated".
function arrayOrEmpty(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// A file's role in the parse result is convention's alone. Roles the model
// gave come back separately, so nothing downstream can mistake a label for a
// fact the parser established.
export async function loadStoredAnalysis(
  db: Db,
  analysis: {
    id: string;
    label: string;
    coverage: unknown;
    projects: unknown;
    /** The parser's Python-level detail, stored at completion; validated below. */
    pythonSymbols: unknown;
    pythonProjects: unknown;
    /** The unified analysis' non-row arrays, stored at completion. */
    analysisDetail: unknown;
  },
): Promise<{ result: ParseResult; modelRoles: Record<string, ModelRole> }> {
  // All five tables are independent reads; running them together turns a
  // five-pass wait into one. Each readAll pages its own table in parallel.
  const [files, edges, routes, symbols, relationships] = await Promise.all([
    readAll((from, to) =>
      db
        .from("files")
        .select("id, path, module, lines, bytes, hash, fan_in, fan_out, reached_by, exports, skip_reason, skip_detail, file_roles(role, source)", { count: "exact" })
        .eq("analysis_id", analysis.id)
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      db
        .from("edges")
        .select("source_file_id, target_file_id, kind, type_only, specifier, line", { count: "exact" })
        .eq("analysis_id", analysis.id)
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      db.from("routes").select("file_id, method, path, line", { count: "exact" }).eq("analysis_id", analysis.id).order("id").range(from, to),
    ),
    readAll((from, to) =>
      db
        .from("symbols")
        .select("file_id, kind, language, qualified_name, name, source_range, exported, evidence, signature, doc_comment, metadata", { count: "exact" })
        .eq("analysis_id", analysis.id)
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      db
        .from("relationships")
        .select("file_id, kind, language, from_kind, from_qualified_name, to_kind, to_qualified_name, source_range, resolution_status, evidence, metadata", { count: "exact" })
        .eq("analysis_id", analysis.id)
        .order("id")
        .range(from, to),
    ),
  ]);

  const pathOf = new Map(files.map((f) => [f.id, f.path]));
  const parsed = files.filter((f) => f.skip_reason === null);
  const skipped = files.filter((f) => f.skip_reason !== null);
  const coverage = typeof analysis.coverage === "object" && analysis.coverage !== null ? analysis.coverage : {};
  const coverageFiles: unknown = Reflect.get(coverage, "files");

  const modelRoles: Record<string, ModelRole> = {};
  for (const f of parsed) {
    const role = f.file_roles[0];
    if (role?.source !== "model") continue;
    if (!isModelRole(role.role)) throw new Error(`Stored model role "${role.role}" on ${f.path} isn't one a model may give`);
    modelRoles[f.path] = role.role;
  }

  const result = validateParseResult({
    schemaVersion: SCHEMA_VERSION,
    root: analysis.label,
    projects: analysis.projects,
    files: parsed
      .map((f) => ({
        path: f.path,
        module: f.module,
        lines: f.lines,
        bytes: f.bytes,
        hash: f.hash,
        fanIn: f.fan_in,
        fanOut: f.fan_out,
        reachedBy: f.reached_by,
        // One row at most: file_id is unique in file_roles.
        role: f.file_roles[0]?.source === "convention" ? f.file_roles[0].role : null,
        exports: f.exports,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    edges: edges.map((e) => ({
      source: pathOf.get(e.source_file_id),
      target: pathOf.get(e.target_file_id),
      kind: e.kind,
      typeOnly: e.type_only,
      specifier: e.specifier,
      line: e.line,
    })),
    routes: routes
      .map((r) => ({ file: pathOf.get(r.file_id), method: r.method, pattern: r.path, line: r.line }))
      .sort((a, b) => a.pattern.localeCompare(b.pattern) || a.method.localeCompare(b.method) || (a.file ?? "").localeCompare(b.file ?? "")),
    coverage: {
      ...coverage,
      files: {
        ...(typeof coverageFiles === "object" && coverageFiles !== null ? coverageFiles : {}),
        skippedFiles: skipped
          .map((f) => ({ path: f.path, reason: f.skip_reason, detail: f.skip_detail }))
          .sort((a, b) => a.path.localeCompare(b.path)),
      },
    },
    // Config problems aren't stored; nothing on the map reads them.
    configs: [],
    // The parser's Python-level detail, stored at completion and handed back
    // through the contract's own validators — corruption fails by field.
    symbols: arrayOrEmpty(analysis.pythonSymbols),
    pythonProjects: arrayOrEmpty(analysis.pythonProjects),
    analysis: {
      ...(typeof analysis.analysisDetail === "object" && analysis.analysisDetail !== null
        ? {
            directories: arrayOrEmpty(Reflect.get(analysis.analysisDetail, "directories")),
            packages: arrayOrEmpty(Reflect.get(analysis.analysisDetail, "packages")),
            unresolvedReferences: arrayOrEmpty(Reflect.get(analysis.analysisDetail, "unresolvedReferences")),
          }
        : {}),
      symbols: symbols.map((s) => {
        const file = pathOf.get(s.file_id) ?? "";
        const sr = s.source_range as { start: number; end: number } | null;
        const line = sr?.start ?? 0;
        return {
          filePath: file,
          kind: s.kind,
          language: s.language,
          qualifiedName: s.qualified_name,
          name: s.name,
          location: { file, line, endLine: sr ? sr.end : null },
          exported: s.exported,
          evidence: s.evidence,
          signature: s.signature ?? undefined,
          docComment: s.doc_comment ?? undefined,
          metadata: (s.metadata as Record<string, unknown>) ?? {},
        };
      }),
      relationships: relationships.map((r) => {
        const file = pathOf.get(r.file_id) ?? "";
        const sr = r.source_range as { start: number; end: number } | null;
        const line = sr?.start ?? 0;
        return {
          filePath: file,
          kind: r.kind,
          language: r.language,
          from: r.from_qualified_name,
          to: r.to_qualified_name,
          fromKind: r.from_kind,
          toKind: r.to_kind,
          location: { file, line, endLine: sr ? sr.end : null },
          status: r.resolution_status,
          evidence: r.evidence,
          metadata: (r.metadata as Record<string, unknown>) ?? {},
        };
      }),
    },
  });
  return { result, modelRoles };
}

type PageResult<T> = { data: T[] | null; error: { message: string } | null; count?: number | null };

// Pages in batches of 6 once the total is known. PostgREST returns at most
// PAGE rows per request, and a large analysis has tens of thousands of
// relationships — sequential pages took ~40s and expired the session token.
export async function readAll<T>(page: (from: number, to: number) => PromiseLike<PageResult<T>>): Promise<T[]> {
  const first = await page(0, PAGE - 1);
  if (first.error) throw new Error(`Reading the stored analysis failed: ${first.error.message}`);
  if (!first.data || first.data.length === 0) return [];
  if (first.data.length < PAGE) return first.data;
  const rows: T[] = [...first.data];
  const total = typeof first.count === "number" ? first.count : null;
  if (total === null) {
    for (let from = PAGE; ; from += PAGE) {
      const { data, error } = await page(from, from + PAGE - 1);
      if (error) throw new Error(`Reading the stored analysis failed: ${error.message}`);
      if (!data) break;
      rows.push(...data);
      if (data.length < PAGE) break;
    }
    return rows;
  }
  const pageCount = Math.ceil(total / PAGE);
  const BATCH = 6;
  for (let start = 1; start < pageCount; start += BATCH) {
    const pages = Array.from({ length: Math.min(BATCH, pageCount - start) }, (_, i) => start + i);
    const results = await Promise.all(pages.map((p) => Promise.resolve(page(p * PAGE, p * PAGE + PAGE - 1))));
    for (const result of results) {
      if (result.error) throw new Error(`Reading the stored analysis failed: ${result.error.message}`);
      if (result.data) rows.push(...result.data);
    }
  }
  return rows;
}
