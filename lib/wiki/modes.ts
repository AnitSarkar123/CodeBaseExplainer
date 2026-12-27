// The four generation modes and what each one turns on. Everything here is
// read off the spec's table: depth of coverage, subsystem budget, and how much
// verification a section gets. No provider knowledge lives in this file.

import type { TemplateId } from "./select.ts";

export type WikiMode = "quick" | "standard" | "deep" | "exhaustive";

export const WIKI_MODES = ["quick", "standard", "deep", "exhaustive"] as const;

export const MODE_LABELS: Record<WikiMode, string> = {
  quick: "quick",
  standard: "standard",
  deep: "deep",
  exhaustive: "exhaustive",
};

export function isWikiMode(value: unknown): value is WikiMode {
  return typeof value === "string" && (WIKI_MODES as readonly string[]).includes(value);
}

/** How much verification runs, in the spec's terms. */
export type VerificationLevel = "citation-check" | "spot" | "full";

export type ModeConfig = {
  mode: WikiMode;
  /** Whether the verifyModel pass runs at all. */
  verification: VerificationLevel;
  /** With "spot": at most this many [source] claims checked per section. */
  spotClaimLimit: number;
  /** Whether failed claims trigger one regeneration with the findings. */
  correction: boolean;
  /** Whether the lesson-ready output contract is added to the prompts. */
  lessonReady: boolean;
  /** Root templates the mode can ask for; the relevance rule may drop some. */
  templates: TemplateId[];
  /** How many subsystems get sections; null takes every fold group. */
  subsystemCap: number | null;
  /** Mermaid diagrams the mode carries, subject to their own evidence rule. */
  diagrams: TemplateId[];
};

export const MODE_CONFIGS: Record<WikiMode, ModeConfig> = {
  quick: {
    mode: "quick",
    verification: "citation-check",
    spotClaimLimit: 0,
    correction: false,
    lessonReady: false,
    templates: ["overview", "stack", "structure", "architecture", "contributing"],
    subsystemCap: 3,
    // Every mode carries at least the architecture diagram: a wiki without
    // one cannot show how its parts fit together.
    diagrams: ["diagram-architecture"],
  },
  standard: {
    mode: "standard",
    verification: "spot",
    spotClaimLimit: 5,
    correction: true,
    lessonReady: false,
    subsystemCap: 8,
    diagrams: ["diagram-architecture"],
    templates: [
      "overview",
      "stack",
      "structure",
      "architecture",
      "modules",
      "entry-points",
      "flows",
      "endpoints",
      "contributing",
    ],
  },
  deep: {
    mode: "deep",
    verification: "full",
    spotClaimLimit: 0,
    correction: true,
    lessonReady: false,
    subsystemCap: null,
    diagrams: ["diagram-architecture", "diagram-sequence", "diagram-data-flow"],
    templates: [
      "overview",
      "stack",
      "structure",
      "architecture",
      "modules",
      "entry-points",
      "flows",
      "endpoints",
      "classes-functions",
      "patterns",
      "data-structures",
      "concurrency",
      "background",
      "error-handling",
      "contributing",
    ],
  },
  exhaustive: {
    mode: "exhaustive",
    verification: "full",
    spotClaimLimit: 0,
    correction: true,
    lessonReady: true,
    subsystemCap: null,
    diagrams: ["diagram-architecture", "diagram-sequence", "diagram-data-flow"],
    templates: [
      "overview",
      "stack",
      "structure",
      "architecture",
      "modules",
      "entry-points",
      "flows",
      "endpoints",
      "classes-functions",
      "patterns",
      "data-structures",
      "concurrency",
      "background",
      "error-handling",
      "extension",
      "deployment",
      "contributing",
    ],
  },
};

/**
 * The proactive trigger's mode, parsed from the WIKI_AUTO_MODE flag: a
 * completed analysis run enqueues the Quick doc set when it's on. Default off
 * on the free tier. A bare "on" means quick; a mode name selects that mode.
 */
export function autoWikiModeFrom(flag: string | undefined): WikiMode | null {
  if (!flag) return null;
  const value = flag.trim().toLowerCase();
  if (value === "" || value === "off" || value === "false" || value === "0") return null;
  if (value === "on" || value === "true" || value === "1") return "quick";
  return isWikiMode(value) ? value : null;
}
