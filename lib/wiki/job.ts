import type { SupabaseClient } from "@supabase/supabase-js";
import { getAiClient } from "../ai/client.ts";
import {
  AbandonedError,
  enqueueJob,
  checkpointJob,
  isJobCancelled,
  type ClaimedJob,
} from "../supabase/queue.ts";
import type { Database, Json } from "../supabase/database.types.ts";
import { MODE_CONFIGS, isWikiMode, type WikiMode } from "./modes.ts";
import { generateSection } from "./generate.ts";
import { buildBundle, contentHash, loadStructure } from "./evidence.ts";
import { allSubsystems, planSections } from "./select.ts";
import { diagramBody, validateDiagram } from "./diagrams.ts";
import type { FailedClaim } from "./verify.ts";
import { verifySection } from "./verify.ts";
import { bumpMetrics, findReusedSection, readSections, upsertSection } from "./store.ts";

// One generate_wiki job: one section, from evidence to stored row. Runs in the
// standalone worker (v1 keeps generation out of Edge Functions — it is
// long-running and the worker path already exists).

type Db = SupabaseClient<Database>;

type WikiJobPayload = { analysisId: string; sectionPath: string; mode: WikiMode; force?: boolean; userId?: string };

function readPayload(payload: Json): WikiJobPayload {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("wiki payload is not an object");
  }
  const { analysisId, sectionPath, mode, force, userId } = payload as Record<string, Json | undefined>;
  if (typeof analysisId !== "string" || typeof sectionPath !== "string" || typeof mode !== "string") {
    throw new Error("wiki payload is missing analysisId, sectionPath or mode");
  }
  if (!isWikiMode(mode)) throw new Error(`wiki payload has an unknown mode "${mode}"`);
  return { analysisId, sectionPath, mode, force: force === true, userId: typeof userId === "string" ? userId : undefined };
}

async function assertAlive(db: Db, msgId: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AbandonedError("aborted");
  if (await isJobCancelled(db, msgId)) throw new AbandonedError("cancelled");
}

async function checkpoint(db: Db, msgId: number, signal: AbortSignal, stage: string, message: string): Promise<void> {
  await assertAlive(db, msgId, signal);
  const held = await checkpointJob(db, msgId, { stage, message });
  if (!held) throw new AbandonedError("lease expired");
}

export async function runWikiSectionJob(db: Db, job: ClaimedJob, signal: AbortSignal): Promise<Json> {
  const startedAt = Date.now();
  const payload = readPayload(job.payload);

  // The request path constructs the AI client on its first chat call; the
  // worker has no such call, so section generation builds the singleton here.
  // Fails the job with the config error if the provider is not configured.
  getAiClient();

  await checkpoint(db, job.msgId, signal, "plan", `Planning ${payload.sectionPath}`);
  const structure = await loadStructure(db, payload.analysisId);
  const plan = planSections(structure, payload.mode);
  const section = plan.sections.find((candidate) => candidate.sectionPath === payload.sectionPath);
  if (!section) {
    // The relevance rule dropped this template since the job was enqueued.
    return { skipped: true, reason: "no longer relevant to the stored structure" };
  }

  await checkpoint(db, job.msgId, signal, "evidence", `Assembling evidence for ${payload.sectionPath}`);
  const summaries = section.kind === "synthesis" ? await subsystemSummaries(db, payload.analysisId, plan.subsystems.length) : [];
  const bundle = buildBundle(structure, section, plan.subsystems, summaries);
  const hash = contentHash(bundle);

  // A previous attempt of this very job may have finished after its lease
  // died. Same evidence, row present: the work is done.
  const mine = (await readSections(db, payload.analysisId)).find((row) => row.section_path === payload.sectionPath);
  if (mine && mine.content_hash === hash && !payload.force) {
    return { cached: true, sectionPath: payload.sectionPath };
  }

  // Content-addressed reuse: unchanged evidence elsewhere in the organization
  // answers without a model call, exactly like a cache hit. An explicit
  // regeneration (force) asks for a fresh pass and skips the cache.
  const reusable = payload.force ? null : await findReusedSection(db, structure.organizationId, payload.analysisId, payload.sectionPath, hash);
  if (reusable) {
    await upsertSection(db, { id: payload.analysisId, organizationId: structure.organizationId }, {
      sectionPath: payload.sectionPath,
      kind: reusable.kind as "subsystem" | "synthesis" | "diagram",
      title: reusable.title,
      body: reusable.body,
      model: reusable.model,
      contentHash: hash,
      citations: reusable.citations as { path?: string; symbol?: string }[],
      droppedCitations: reusable.dropped_citations,
      verificationStatus: reusable.verification_status as "unverified" | "passed" | "corrected" | "flagged",
      failedClaims: reusable.failed_claims as Array<{ claim: string; reason: string }>,
    });
    await bumpMetrics(db, payload.analysisId, structure.organizationId, {
      promptTokens: 0,
      completionTokens: 0,
      droppedCitations: 0,
      verificationPassed: reusable.verification_status === "passed" || reusable.verification_status === "corrected" ? 1 : 0,
      verificationFailed: reusable.verification_status === "flagged" ? 1 : 0,
      wallTimeMs: Date.now() - startedAt,
    });
    return { reused: true, sectionPath: payload.sectionPath, from: reusable.analysis_id };
  }

  await checkpoint(db, job.msgId, signal, "generate", `Writing ${payload.sectionPath}`);
  const written = await generateSection(bundle);
  let body = written.body;
  let tokens = written.tokens;
  let failed: FailedClaim[] = [];
  let status: "unverified" | "passed" | "corrected" | "flagged" = "unverified";

  const modeConfig = MODE_CONFIGS[payload.mode];
  if (modeConfig.verification !== "citation-check") {
    await checkpoint(db, job.msgId, signal, "verify", `Verifying ${payload.sectionPath}`);
    const claimLimit = modeConfig.verification === "spot" ? modeConfig.spotClaimLimit : null;
    const verdict = await verifySection(bundle, body, claimLimit);
    tokens = {
      prompt: tokens.prompt + verdict.tokens.prompt,
      completion: tokens.completion + verdict.tokens.completion,
    };
    failed = verdict.failed;
    const neededCorrection = failed.length > 0;

    if (failed.length > 0 && modeConfig.correction) {
      await checkpoint(db, job.msgId, signal, "correct", `Correcting ${payload.sectionPath}`);
      const rewritten = await generateSection(bundle, failed);
      const rechecked = await verifySection(bundle, rewritten.body, claimLimit);
      tokens = {
        prompt: tokens.prompt + rewritten.tokens.prompt + rechecked.tokens.prompt,
        completion: tokens.completion + rewritten.tokens.completion + rechecked.tokens.completion,
      };
      // The corrected draft stands either way; the question is whether it
      // still carries failed claims.
      body = rewritten.body;
      failed = rechecked.failed;
    }

    if (failed.length === 0) {
      // A section that needed the correction pass and came back clean stands
      // as corrected, not as if it passed the first time.
      status = neededCorrection ? "corrected" : "passed";
    } else {
      status = "flagged";
      body = annotate(body, failed);
    }
  }

  // Every model-written page carries one diagram from the stored graph, the
  // way a generated wiki illustrates each page. It is assembled from parsed
  // facts and validated; when no diagram fits the evidence, the page stays as
  // it is rather than showing an empty picture.
  const illustrated = withDiagram(body, section.template, structure);

  await checkpoint(db, job.msgId, signal, "store", `Storing ${payload.sectionPath}`);
  await upsertSection(db, { id: payload.analysisId, organizationId: structure.organizationId }, {
    sectionPath: payload.sectionPath,
    kind: section.kind,
    title: section.title,
    body: illustrated,
    model: written.model,
    contentHash: hash,
    citations: written.citations,
    droppedCitations: written.dropped,
    verificationStatus: status,
    failedClaims: failed,
  });
  await bumpMetrics(db, payload.analysisId, structure.organizationId, {
    promptTokens: tokens.prompt,
    completionTokens: tokens.completion,
    droppedCitations: written.dropped,
    verificationPassed: status === "passed" || status === "corrected" ? 1 : 0,
    verificationFailed: status === "flagged" ? 1 : 0,
    wallTimeMs: Date.now() - startedAt,
  });

  // Asynchronous independent verification of the stored section.
  try {
    await enqueueJob(
      db,
      structure.organizationId,
      "verify_citations",
      `verify:wiki:${payload.analysisId}:${payload.sectionPath}:${Date.now()}`,
      { analysisId: payload.analysisId, kind: "wiki", ref: payload.sectionPath, mode: payload.mode, ...(payload.userId ? { userId: payload.userId } : {}) },
      { analysisId: payload.analysisId, maxAttempts: 1 },
    );
  } catch {
    // Verification is additive; never fail the section on an enqueue problem.
  }

  return { sectionPath: payload.sectionPath, status, dropped: written.dropped, tokens };
}

/**
 * The stored subsystem sections a synthesis section consumes — summaries, not
 * raw files. Synthesis jobs are enqueued after subsystem jobs, so a missing
 * section here means "not finished yet", which is a retry, not an error to
 * paper over.
 */
async function subsystemSummaries(db: Db, analysisId: string, expected: number): Promise<SectionBundleSummaries> {
  const rows = (await readSections(db, analysisId)).filter((row) => row.kind === "subsystem");
  if (rows.length < expected) {
    throw new Error(`waiting for subsystem sections: ${rows.length} of ${expected} stored`);
  }
  // Largest first, capped: a synthesis prompt must not grow with the
  // repository without bound. The count states what was left out.
  const capped = rows
    .map((row) => ({
      sectionPath: row.section_path,
      title: row.title,
      files: (row.citations as Array<{ path?: string }>).map((citation) => citation.path).filter((path): path is string => typeof path === "string"),
      body: row.body.length > SUMMARY_BODY_CAP ? `${row.body.slice(0, SUMMARY_BODY_CAP)}\n[… summary truncated]` : row.body,
    }))
    .sort((a, b) => b.body.length - a.body.length)
    .slice(0, SUMMARY_COUNT_CAP);
  if (rows.length > SUMMARY_COUNT_CAP) {
    capped.push({
      sectionPath: "root:_omitted",
      title: `${rows.length - SUMMARY_COUNT_CAP} smaller subsystems omitted`,
      files: [],
      body: "Their full sections stand on their own in this document; they are not repeated here.",
    });
  }
  return capped.sort((a, b) => a.sectionPath.localeCompare(b.sectionPath));
}

type SectionBundleSummaries = Awaited<ReturnType<typeof buildBundle>>["summaries"];

const SUMMARY_BODY_CAP = 4_000;
const SUMMARY_COUNT_CAP = 8;

/** Failed claims are marked in the document, never silently kept. */
function annotate(body: string, failed: FailedClaim[]): string {
  const lines = [
    "",
    "> **Unverified claims** — the verifier could not support these against the stored structure:",
    ...failed.map((claim) => `> - "${claim.claim}" — ${claim.reason}`),
  ];
  return `${body}\n${lines.join("\n")}`;
}

type Structure = Parameters<typeof planSections>[0];

const DIAGRAM_FOR_TEMPLATE: Record<string, string> = {
  overview: "diagram-architecture",
  stack: "diagram-architecture",
  structure: "diagram-architecture",
  architecture: "diagram-architecture",
  modules: "diagram-architecture",
  patterns: "diagram-architecture",
  "data-structures": "diagram-architecture",
  extension: "diagram-architecture",
  contributing: "diagram-architecture",
  flows: "diagram-sequence",
  "entry-points": "diagram-sequence",
  endpoints: "diagram-sequence",
  "classes-functions": "diagram-sequence",
};

/** One diagram per page, chosen for the template and falling back through the
 *  other generators; a diagram that fails the fact check is left out. */
function withDiagram(body: string, template: string, structure: Structure): string {
  const order = Array.from(
    new Set([DIAGRAM_FOR_TEMPLATE[template] ?? "diagram-architecture", "diagram-architecture", "diagram-data-flow", "diagram-sequence"]),
  );
  const subsystems = allSubsystems(structure);
  for (const candidate of order) {
    try {
      const diagram = diagramBody(candidate, structure, subsystems);
      if (validateDiagram(candidate, diagram, structure, subsystems).length === 0) return `${body}\n\n${diagram}`;
    } catch {
      // this generator has nothing for this structure — try the next one
    }
  }
  return body;
}
