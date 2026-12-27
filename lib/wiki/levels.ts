// Explanation levels for the docs reader. A section's level follows from what
// its template documents: repository-shape sections read intuitively,
// subsystem and flow sections read technically, symbol-level sections are for
// implementation detail. Pure and client-safe: the sidebar filters on it.

export type ExplanationLevel = "intuitive" | "technical" | "implementation";

const INTUITIVE = new Set(["overview", "stack", "structure", "architecture"]);
const IMPLEMENTATION = new Set([
  "classes-functions",
  "patterns",
  "data-structures",
  "concurrency",
  "error-handling",
]);

/** The level a stored section sits at, read off its section_path and kind. */
export function sectionLevel(sectionPath: string, kind: string): ExplanationLevel {
  if (kind === "diagram") return "intuitive";
  if (kind === "subsystem") return "technical";
  const template = sectionPath.slice("root:".length);
  if (IMPLEMENTATION.has(template)) return "implementation";
  if (INTUITIVE.has(template)) return "intuitive";
  return "technical";
}

/** A level selection shows that level and everything beneath it. */
export function levelCovers(selected: ExplanationLevel, level: ExplanationLevel): boolean {
  if (selected === "implementation") return true;
  if (selected === "technical") return level !== "implementation";
  return level === "intuitive";
}

export const LEVEL_LABELS: Record<ExplanationLevel, string> = {
  intuitive: "Overview",
  technical: "Technical",
  implementation: "Details",
};
