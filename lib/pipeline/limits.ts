// Analysis modes and hard resource limits for the free-tier deployment
// (Vercel Hobby: 300 s function / 2 GB RAM; Supabase Free: 500 MB database,
// 1 GB storage). Large repositories are not rejected outright: the "large"
// mode samples a bounded subset and records exactly what was left out.

export type AnalysisMode = "standard" | "large";

export type AnalysisLimits = {
  mode: AnalysisMode;
  /** Candidate code files read into memory and parsed. */
  maxFiles: number;
  /** Total bytes of candidate files read (bounds parser memory). */
  maxCandidateBytes: number;
  /** Per-file byte cap. */
  maxFileBytes: number;
  /** Extra directory names skipped while walking (lower-case match). */
  excludedDirs: readonly string[];
  /** Streaming archive limits (the archive itself is never kept on disk). */
  maxArchiveBytes: number;
  maxExtractedBytes: number;
  maxArchiveEntries: number;
  /** Repositories whose GitHub metadata size exceeds this are refused even in large mode. */
  hardMaxRepoBytes: number;
};

export const LARGE_EXCLUDED_DIRS: readonly string[] = [
  "third_party",
  "third-party",
  "thirdparty",
  "vendor",
  "vendored",
  "extern",
  "external",
  "deps",
  "bower_components",
  "jquery",
  "testdata",
  "test-data",
  "fixtures",
  "__fixtures__",
  "generated",
  "gen",
  "build",
  "dist",
  "out",
  "coverage",
  "site-packages",
];

export const ANALYSIS_LIMITS: Record<AnalysisMode, AnalysisLimits> = {
  standard: {
    mode: "standard",
    maxFiles: 5_000,
    maxCandidateBytes: 96 * 1024 * 1024,
    maxFileBytes: 1024 * 1024,
    excludedDirs: [],
    maxArchiveBytes: 100 * 1024 * 1024,
    maxExtractedBytes: 250 * 1024 * 1024,
    maxArchiveEntries: 20_000,
    hardMaxRepoBytes: 2 * 1024 * 1024 * 1024,
  },
  large: {
    mode: "large",
    maxFiles: 1_500,
    maxCandidateBytes: 32 * 1024 * 1024,
    maxFileBytes: 512 * 1024,
    excludedDirs: LARGE_EXCLUDED_DIRS,
    maxArchiveBytes: 1024 * 1024 * 1024,
    maxExtractedBytes: 128 * 1024 * 1024,
    maxArchiveEntries: 400_000,
    hardMaxRepoBytes: 4 * 1024 * 1024 * 1024,
  },
};

/** Repos above this size use the bounded "large" mode automatically. */
export const LARGE_MODE_THRESHOLD_BYTES = 140 * 1024 * 1024;

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function chooseAnalysisMode(estimatedBytes: number): AnalysisMode {
  return estimatedBytes > LARGE_MODE_THRESHOLD_BYTES ? "large" : "standard";
}

/** The mode's limits with optional environment overrides for self-hosted workers. */
export function limitsFor(mode: AnalysisMode): AnalysisLimits {
  const base = ANALYSIS_LIMITS[mode];
  return {
    ...base,
    maxFiles: envInt("ANALYSIS_MAX_FILES", base.maxFiles),
    maxCandidateBytes: envInt("ANALYSIS_MAX_CANDIDATE_BYTES", base.maxCandidateBytes),
    maxFileBytes: envInt("ANALYSIS_MAX_FILE_BYTES", base.maxFileBytes),
    maxArchiveBytes: envInt("ANALYSIS_MAX_ARCHIVE_BYTES", base.maxArchiveBytes),
    maxExtractedBytes: envInt("ANALYSIS_MAX_EXTRACTED_BYTES", base.maxExtractedBytes),
    maxArchiveEntries: envInt("ANALYSIS_MAX_ARCHIVE_ENTRIES", base.maxArchiveEntries),
  };
}

/** A GitHub size estimate that could not be read falls back to standard mode. */
export function limitsForEstimate(estimatedBytes: number | null): AnalysisLimits {
  return limitsFor(estimatedBytes === null ? "standard" : chooseAnalysisMode(estimatedBytes));
}
