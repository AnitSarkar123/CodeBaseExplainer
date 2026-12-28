import { checkClaimCitations, checkLessonScene, checkTerminology } from "./deterministic.ts";
import { evidenceSummary, fetchEvidenceExcerpts, type VerificationEvidence } from "./evidence.ts";
import { extractClaimsFor } from "./extract.ts";
import { modelVerifyClaims, type VerifyContext, type VerifierResult } from "./model.ts";
import {
  MODEL_CLAIM_BUDGET,
  type ClaimResult,
  type ExtractedClaim,
  type VerificationIssue,
  type VerificationReport,
  type VerificationStatus,
  type VerificationSummary,
  type VerifyContentInput,
} from "./types.ts";

// The verification pipeline. Extraction → deterministic checks → independent
// model check → statuses. Deterministic evidence decides verification; the
// model can only flag a claim as contradicted or unclear.

export type VerifyOptions = {
  mode?: string;
  /** Skip the model pass entirely (useful for quick mode and tests). */
  useModel?: boolean;
  /** Injectable for tests; defaults to the reasoner's verifyModel call. */
  modelVerifier?: (
    claims: Array<Pick<ExtractedClaim, "text" | "citations">>,
    context: VerifyContext,
  ) => Promise<VerifierResult[]>;
  attempts?: number;
  corrected?: boolean;
};

function emptySummary(): VerificationSummary {
  return {
    total: 0,
    verified: 0,
    partiallySupported: 0,
    inferred: 0,
    unresolved: 0,
    invalidCitations: 0,
    unsupportedClaims: 0,
    terminologyIssues: 0,
    sceneIssues: 0,
  };
}

export async function verifyContent(
  input: VerifyContentInput,
  evidence: VerificationEvidence,
  options: VerifyOptions = {},
): Promise<VerificationReport> {
  const mode = options.mode ?? "deep";
  const claims = extractClaimsFor(input.kind, input.kind === "lesson" ? input.lesson : input.body);
  const issues: VerificationIssue[] = [];

  if (input.kind === "lesson") issues.push(...checkLessonScene(input.lesson, evidence));
  else issues.push(...checkTerminology(input.body, evidence));

  const sourceIndexes = claims.map((claim, index) => (claim.label === "source" ? index : -1)).filter((index) => index >= 0);
  const budget = Math.max(0, MODEL_CLAIM_BUDGET[mode] ?? 10);

  const verdicts = new Map<number, VerifierResult>();
  let modelUsed = false;
  if (options.useModel !== false && budget > 0 && sourceIndexes.length > 0) {
    const toCheck = sourceIndexes.slice(0, budget).map((index) => ({
      text: claims[index].text,
      citations: claims[index].citations,
    }));
    const citedFiles = toCheck.flatMap((claim) =>
      claim.citations.flatMap((ref) => (ref.kind === "range" || ref.kind === "file" ? [ref.target] : [])),
    );
    const context: VerifyContext = {
      evidenceSummary: evidenceSummary(evidence),
      excerpts: await fetchEvidenceExcerpts(evidence, citedFiles),
    };
    try {
      const verifier = options.modelVerifier ?? modelVerifyClaims;
      const results = await verifier(toCheck, context);
      modelUsed = true;
      for (const result of results) verdicts.set(result.index, result);
    } catch {
      // A failed model pass never blocks the deterministic result.
    }
  }

  const summary = emptySummary();
  const claimResults: ClaimResult[] = claims.map((claim, index) => {
    const checks = checkClaimCitations(claim, evidence);
    const claimIssues: ClaimResult["issues"] = [];
    let status: VerificationStatus;
    let modelVerdict: ClaimResult["modelVerdict"] = "not-checked";
    let modelReason: string | undefined;

    const sourceSlot = sourceIndexes.indexOf(index);
    const verdict = sourceSlot >= 0 && sourceSlot < budget ? verdicts.get(sourceSlot) : undefined;
    if (verdict) {
      modelVerdict = verdict.verdict;
      modelReason = verdict.reason || undefined;
    }

    if (claim.label !== "source") {
      status = "inferred";
    } else {
      const failed = checks.filter((check) => !check.ok);
      const okCount = checks.length - failed.length;
      if (verdict?.verdict === "contradicted") {
        status = "unresolved";
        claimIssues.push("unsupported-claim");
        issues.push({
          kind: "unsupported-claim",
          detail: `${claim.text.slice(0, 160)} — ${verdict.reason || "contradicted by evidence"}`,
        });
      } else if (checks.length === 0) {
        status = "unresolved";
        claimIssues.push("missing-coverage");
        issues.push({ kind: "missing-coverage", detail: `${claim.text.slice(0, 160)} — no citation` });
      } else if (failed.length === 0) {
        status = "verified";
      } else if (okCount > 0) {
        status = "partially-supported";
        claimIssues.push("incorrect-citation");
      } else {
        status = "unresolved";
        claimIssues.push("incorrect-citation");
      }
      for (const failure of failed) {
        issues.push({
          kind: "incorrect-citation",
          detail: `${describeRef(failure.ref)} — ${failure.reason ?? "citation not found"}`,
          ref: failure.ref.target,
        });
      }
    }

    summary.total += 1;
    if (status === "verified") summary.verified += 1;
    else if (status === "partially-supported") summary.partiallySupported += 1;
    else if (status === "inferred") summary.inferred += 1;
    else summary.unresolved += 1;
    summary.invalidCitations += checks.filter((check) => !check.ok).length;

    return { text: claim.text, label: claim.label, status, citations: checks, modelVerdict, modelReason, issues: claimIssues };
  });

  for (const issue of issues) {
    if (issue.kind === "unsupported-claim") summary.unsupportedClaims += 1;
    else if (issue.kind === "inconsistent-terminology") summary.terminologyIssues += 1;
    else if (issue.kind === "invalid-scene") summary.sceneIssues += 1;
  }

  const blocking =
    issues.some(
      (issue) =>
        issue.kind === "invalid-scene" ||
        issue.kind === "unsupported-claim" ||
        issue.kind === "incorrect-citation" ||
        issue.kind === "missing-coverage",
    ) || summary.unresolved > 0;
  let status: VerificationStatus;
  if (sourceIndexes.length === 0) status = claims.length > 0 ? "inferred" : "unresolved";
  else if (!blocking && summary.verified === sourceIndexes.length) status = "verified";
  else if (summary.verified > 0 || summary.partiallySupported > 0) status = "partially-supported";
  else status = "unresolved";

  if (claims.length === 0) {
    issues.push({ kind: "missing-coverage", detail: "no labelled claims were found to verify" });
  }

  return {
    contentKind: input.kind,
    contentRef: input.ref,
    status,
    summary,
    claims: claimResults,
    issues,
    attempts: options.attempts ?? 0,
    corrected: options.corrected ?? false,
    modelUsed,
    mode,
    checkedAt: new Date().toISOString(),
  };
}

function describeRef(ref: { kind: string; target: string; start?: number; end?: number }): string {
  if (ref.kind === "range") return `${ref.target}:${ref.start}-${ref.end}`;
  return `${ref.kind}:${ref.target}`;
}
