import type { Db } from "../agent/context.ts";
import type { Database, Json } from "../supabase/database.types.ts";

// Row access for sectioned wiki storage. Replace semantics are upserts on
// (analysis_id, organization_id, section_path): a re-run overwrites the
// sections whose evidence changed and leaves the rest standing, which is what
// makes incremental regeneration possible.

export type WikiSectionRow = Database["public"]["Tables"]["wiki_sections"]["Row"];

export type SectionWrite = {
  sectionPath: string;
  kind: "subsystem" | "synthesis" | "diagram";
  title: string;
  body: string;
  model: string;
  contentHash: string;
  citations: { path?: string; symbol?: string }[];
  droppedCitations: number;
  verificationStatus: "unverified" | "passed" | "corrected" | "flagged";
  failedClaims: Array<{ claim: string; reason: string }>;
};

export async function readSections(db: Db, analysisId: string): Promise<WikiSectionRow[]> {
  const { data, error } = await db
    .from("wiki_sections")
    .select("*")
    .eq("analysis_id", analysisId)
    .order("section_path");
  if (error) throw new Error(`reading the wiki sections failed: ${error.message}`);
  return data ?? [];
}

export async function upsertSection(
  db: Db,
  target: { id: string; organizationId: string },
  section: SectionWrite,
): Promise<void> {
  const { error } = await db.from("wiki_sections").upsert(
    {
      organization_id: target.organizationId,
      analysis_id: target.id,
      section_path: section.sectionPath,
      kind: section.kind,
      title: section.title,
      body: section.body,
      model: section.model,
      content_hash: section.contentHash,
      citations: section.citations as Json,
      dropped_citations: section.droppedCitations,
      verification_status: section.verificationStatus,
      failed_claims: section.failedClaims as Json,
    },
    { onConflict: "analysis_id, organization_id, section_path" },
  );
  if (error) throw new Error(`storing the wiki section failed: ${error.message}`);
}

/**
 * A row with this exact evidence hash from another analysis of this
 * organization. Flagged rows never reuse: their content carries rejected
 * claims, and a cache hit must not resurrect them.
 */
export async function findReusedSection(
  db: Db,
  organizationId: string,
  analysisId: string,
  sectionPath: string,
  contentHash: string,
): Promise<WikiSectionRow | null> {
  const { data, error } = await db
    .from("wiki_sections")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("section_path", sectionPath)
    .eq("content_hash", contentHash)
    .neq("analysis_id", analysisId)
    .neq("verification_status", "flagged")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`looking for a reusable wiki section failed: ${error.message}`);
  return data?.[0] ?? null;
}

/** Sections whose template the new plan no longer contains go away. */
export async function pruneSections(db: Db, analysisId: string, keepPaths: ReadonlySet<string>): Promise<number> {
  const existing = await readSections(db, analysisId);
  const stale = existing.filter((row) => !keepPaths.has(row.section_path));
  for (const row of stale) {
    const { error } = await db.from("wiki_sections").delete().eq("id", row.id).eq("organization_id", row.organization_id);
    if (error) throw new Error(`pruning a stale wiki section failed: ${error.message}`);
  }
  return stale.length;
}

export type MetricsRow = Database["public"]["Tables"]["wiki_generation_metrics"]["Row"];

export async function readMetrics(db: Db, analysisId: string): Promise<MetricsRow | null> {
  const { data, error } = await db.from("wiki_generation_metrics").select("*").eq("analysis_id", analysisId).maybeSingle();
  if (error) throw new Error(`reading the wiki metrics failed: ${error.message}`);
  return data ?? null;
}

/**
 * The run's metrics row; created by the plan, bumped by section jobs. A run
 * that is still going keeps its row (and its run_key, so re-POSTs dedup);
 * only a fresh or finished run gets a new one.
 */
export async function startMetrics(
  db: Db,
  target: { id: string; organizationId: string },
  mode: string,
  runKey: string,
  relevantTemplates: number,
  sectionsGenerated: number,
  /** True when the previous row belongs to a still-running run worth keeping. */
  keepExisting: MetricsRow | null,
): Promise<void> {
  if (keepExisting && keepExisting.run_key === runKey) return;
  const deleted = await db.from("wiki_generation_metrics").delete().eq("analysis_id", target.id);
  if (deleted.error) throw new Error(`replacing the wiki metrics failed: ${deleted.error.message}`);
  const { error } = await db.from("wiki_generation_metrics").insert({
    organization_id: target.organizationId,
    analysis_id: target.id,
    run_key: runKey,
    mode,
    relevant_templates: relevantTemplates,
    sections_generated: sectionsGenerated,
  });
  if (error) throw new Error(`starting the wiki metrics failed: ${error.message}`);
}

export async function bumpMetrics(
  db: Db,
  analysisId: string,
  organizationId: string,
  contribution: {
    promptTokens: number;
    completionTokens: number;
    droppedCitations: number;
    verificationPassed: number;
    verificationFailed: number;
    wallTimeMs: number;
  },
): Promise<void> {
  const { error } = await db.rpc("bump_wiki_metrics", {
    p_analysis_id: analysisId,
    p_organization_id: organizationId,
    p_prompt_tokens: contribution.promptTokens,
    p_completion_tokens: contribution.completionTokens,
    p_dropped_citations: contribution.droppedCitations,
    p_verification_passed: contribution.verificationPassed,
    p_verification_failed: contribution.verificationFailed,
    p_wall_time_ms: contribution.wallTimeMs,
  });
  if (error) throw new Error(`bumping the wiki metrics failed: ${error.message}`);
}
