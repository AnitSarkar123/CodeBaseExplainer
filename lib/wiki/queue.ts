import { randomUUID } from "node:crypto";
import type { Db } from "../agent/context.ts";
import { readEnvTrimmed } from "../ai/env.ts";
import { enqueueJob } from "../supabase/queue.ts";
import { diagramBody, validateDiagram } from "./diagrams.ts";
import { buildBundle, contentHash, loadStructure } from "./evidence.ts";
import { autoWikiModeFrom, type WikiMode } from "./modes.ts";
import { allSubsystems, planSections } from "./select.ts";
import { pruneSections, readMetrics, readSections, startMetrics, upsertSection } from "./store.ts";

// The plan-and-enqueue step. It runs where a document run starts (the wiki
// route, or the proactive trigger on a completed analysis): it selects the
// sections, stores the deterministic diagrams, and hands every model-written
// section to the queue as its own job. No model call happens here.

export type WikiRunPlan = {
  mode: WikiMode;
  /** Sections handed to the queue now. */
  queuedNow: number;
  /** Sections a previous enqueue still holds (idempotency kept them). */
  alreadyQueued: number;
  diagrams: number;
  pruned: number;
  skippedTemplates: string[];
  sections: Array<{ sectionPath: string; kind: string; title: string }>;
};

export async function planWikiRun(db: Db, analysisId: string, mode: WikiMode, userId?: string): Promise<WikiRunPlan> {
  const structure = await loadStructure(db, analysisId);
  const plan = planSections(structure, mode);
  const keepPaths = new Set(plan.sections.map((section) => section.sectionPath));
  const pruned = await pruneSections(db, analysisId, keepPaths);

  // Diagrams are assembled from stored facts, not generated: every node and
  // edge exists in the graph by construction. A validation failure here is a
  // bug in the assembly, so it fails loudly instead of regenerating.
  let diagrams = 0;
  // Diagrams show the whole folded tree, not the mode's section budget: a
  // map with three boxes hiding the rest of the repository isn't a map.
  const diagramSubsystems = allSubsystems(structure);
  for (const section of plan.sections) {
    if (section.kind !== "diagram") continue;
    const body = diagramBody(section.template, structure, diagramSubsystems);
    const problems = validateDiagram(section.template, body, structure, diagramSubsystems);
    if (problems.length > 0) {
      throw new Error(`diagram ${section.sectionPath} references facts outside the stored graph: ${problems.join("; ")}`);
    }
    await upsertSection(db, { id: analysisId, organizationId: structure.organizationId }, {
      sectionPath: section.sectionPath,
      kind: "diagram",
      title: section.title,
      body,
      model: "deterministic",
      contentHash: contentHash(buildBundle(structure, section, diagramSubsystems, [])),
      citations: [],
      droppedCitations: 0,
      verificationStatus: "unverified",
      failedClaims: [],
    });
    diagrams++;
  }

  const modelSections = plan.sections.filter((section) => section.kind !== "diagram");

  // Idempotency is per run, not forever: a run still in flight keeps its key
  // so a second POST deduplicates instead of doubling every model call, and a
  // finished run gets a fresh key so "Regenerate" actually regenerates.
  const previous = await readMetrics(db, analysisId);
  const stored = (await readSections(db, analysisId)).filter((row) => row.kind !== "diagram");
  const runFinished = previous !== null && stored.length >= previous.sections_generated;
  const runKey = previous !== null && !runFinished ? previous.run_key : randomUUID();
  await startMetrics(db, { id: analysisId, organizationId: structure.organizationId }, mode, runKey, plan.sections.length, modelSections.length, previous);

  let queuedNow = 0;
  let alreadyQueued = 0;
  for (const section of modelSections) {
    // Synthesis jobs wait for subsystem sections to exist and say so loudly
    // when they retry; queue dependencies would leave them queued forever
    // behind a dead-lettered dependency.
    const result = await enqueueJob(
      db,
      structure.organizationId,
      "generate_wiki",
      `wiki-section:${analysisId}:${runKey}:${section.sectionPath}`,
      { analysisId, sectionPath: section.sectionPath, mode, ...(userId ? { userId } : {}) },
      {
        analysisId,
        // Retry budget covers the wait for subsystem sections plus transient
        // provider failures; the queue's own backoff spaces the attempts.
        maxAttempts: section.kind === "synthesis" ? 10 : 5,
      },
    );
    if (result.deduplicated) alreadyQueued++;
    else queuedNow++;
  }

  return {
    mode,
    queuedNow,
    alreadyQueued,
    diagrams,
    pruned,
    skippedTemplates: plan.skippedTemplates,
    sections: plan.sections.map((section) => ({ sectionPath: section.sectionPath, kind: section.kind, title: section.title })),
  };
}

/**
 * One section, again: its stored row goes away and its job re-enqueues with a
 * fresh key, because the per-run key would deduplicate against the run that
 * already wrote it. Diagrams are recomputed in place — they never had a model
 * call to repeat.
 */
export async function regenerateSection(db: Db, analysisId: string, sectionPath: string, userId?: string): Promise<{ kind: string; requeued: boolean }> {
  const structure = await loadStructure(db, analysisId);
  const metrics = await readMetrics(db, analysisId);
  const mode: WikiMode = (metrics?.mode as WikiMode | undefined) ?? "standard";
  const plan = planSections(structure, mode);
  const section = plan.sections.find((candidate) => candidate.sectionPath === sectionPath);
  if (!section) throw new Error(`section ${sectionPath} is not part of this analysis' plan`);

  if (section.kind === "diagram") {
    const diagramSubsystems = allSubsystems(structure);
    const body = diagramBody(section.template, structure, diagramSubsystems);
    const problems = validateDiagram(section.template, body, structure, diagramSubsystems);
    if (problems.length > 0) {
      throw new Error(`diagram ${sectionPath} references facts outside the stored graph: ${problems.join("; ")}`);
    }
    await upsertSection(db, { id: analysisId, organizationId: structure.organizationId }, {
      sectionPath,
      kind: "diagram",
      title: section.title,
      body,
      model: "deterministic",
      contentHash: contentHash(buildBundle(structure, section, diagramSubsystems, [])),
      citations: [],
      droppedCitations: 0,
      verificationStatus: "unverified",
      failedClaims: [],
    });
    return { kind: "diagram", requeued: false };
  }

  const existing = (await readSections(db, analysisId)).find((row) => row.section_path === sectionPath);
  if (existing) {
    const deleted = await db
      .from("wiki_sections")
      .delete()
      .eq("analysis_id", analysisId)
      .eq("organization_id", structure.organizationId)
      .eq("section_path", sectionPath);
    if (deleted.error) throw new Error(`clearing ${sectionPath} failed: ${deleted.error.message}`);
  }
  await enqueueJob(
    db,
    structure.organizationId,
    "generate_wiki",
    `wiki-section:${analysisId}:${sectionPath}:${randomUUID()}`,
    // force: an explicit regeneration is a request for a fresh model pass,
    // not for the cache answer the last run already produced.
    { analysisId, sectionPath, mode, force: true, ...(userId ? { userId } : {}) },
    { analysisId, maxAttempts: section.kind === "synthesis" ? 10 : 5 },
  );
  return { kind: section.kind, requeued: true };
}

/**
 * The proactive trigger: a completed analysis run enqueues the configured doc
 * set when WIKI_AUTO_MODE is set. Default off on the free tier. A trigger
 * failure must not fail the analysis that finished, so it is reported, not
 * thrown.
 */
export async function maybeAutoEnqueueWiki(db: Db, analysisId: string, flag?: string): Promise<void> {
  const raw = flag ?? readEnvTrimmed("WIKI_AUTO_MODE");
  const mode = autoWikiModeFrom(raw);
  if (!mode) return;
  try {
    await planWikiRun(db, analysisId, mode);
  } catch (error) {
    console.error(`auto wiki generation for ${analysisId} failed to enqueue:`, error instanceof Error ? error.message : error);
  }
}
