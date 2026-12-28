// The verification pipeline's data model. Deterministic checks (paths, symbols,
// ranges, graph edges, scene schema) decide what is "verified"; the independent
// model pass can only downgrade a claim or add context, never promote it.

export const VERIFICATION_STATUSES = ["verified", "partially-supported", "inferred", "unresolved"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const ISSUE_KINDS = [
  "unsupported-claim",
  "incorrect-citation",
  "missing-coverage",
  "inconsistent-terminology",
  "invalid-scene",
] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];

export type CitationRef =
  | { kind: "file"; target: string }
  | { kind: "symbol"; target: string }
  | { kind: "range"; target: string; start: number; end: number };

export type ClaimLabel = "source" | "inferred" | "hypothetical";

export type ExtractedClaim = {
  text: string;
  label: ClaimLabel;
  citations: CitationRef[];
};

export type CitationCheck = { ref: CitationRef; ok: boolean; reason?: string };

export type ModelVerdict = "supported" | "contradicted" | "unclear" | "not-checked";

export type ClaimResult = {
  text: string;
  label: ClaimLabel;
  status: VerificationStatus;
  citations: CitationCheck[];
  modelVerdict: ModelVerdict;
  modelReason?: string;
  issues: IssueKind[];
};

export type VerificationIssue = { kind: IssueKind; detail: string; ref?: string };

export type VerificationSummary = {
  total: number;
  verified: number;
  partiallySupported: number;
  inferred: number;
  unresolved: number;
  invalidCitations: number;
  unsupportedClaims: number;
  terminologyIssues: number;
  sceneIssues: number;
};

export type VerificationReport = {
  contentKind: "wiki" | "lesson" | "chat" | "tutor";
  contentRef: string;
  status: VerificationStatus;
  summary: VerificationSummary;
  claims: ClaimResult[];
  issues: VerificationIssue[];
  /** Correction rounds already spent (0 = first pass). */
  attempts: number;
  corrected: boolean;
  modelUsed: boolean;
  mode: string;
  checkedAt: string;
};

export type VerifyContentInput =
  | { kind: "wiki"; ref: string; body: string }
  | { kind: "lesson"; ref: string; body: string; lesson: unknown }
  | { kind: "chat"; ref: string; body: string }
  | { kind: "tutor"; ref: string; body: string };

/**
 * How many correction rounds each wiki mode is allowed. Bounded so a stubborn
 * claim can never spin a regeneration loop.
 */
export const CORRECTION_BUDGET: Record<string, number> = {
  quick: 0,
  standard: 1,
  deep: 1,
  exhaustive: 2,
};

/** How many claims the independent model pass is allowed to check per run. */
export const MODEL_CLAIM_BUDGET: Record<string, number> = {
  quick: 0,
  standard: 4,
  deep: 10,
  exhaustive: 16,
};
