import type { Structure } from "../wiki/select.ts";
import { COURSE_SUBJECTS, type CourseSubject } from "./schema.ts";

// Which course subjects the stored parse can actually justify. This is a
// deterministic gate computed from the evidence — the outline prompt lists it
// and lessons for other subjects are rejected, so a course can never contain
// a topic the repository does not show.

type Shape = Pick<Structure, "files" | "edges" | "routes" | "symbols" | "calls" | "projects"> & {
  files: Array<{ path: string; fanIn?: number }>;
};

const KIND_SET = new Set(["class", "interface", "struct", "trait", "enum", "type"]);

function any(values: string[], pattern: RegExp): boolean {
  return values.some((value) => pattern.test(value));
}

export function eligibleSubjects(structure: Shape): CourseSubject[] {
  const files = structure.files.map((file) => file.path);
  const symbols = structure.symbols.map((symbol) => `${symbol.name} ${symbol.kind} ${symbol.file}`);
  const classifiers = [...files, ...symbols];
  const classLike = structure.symbols.filter((symbol) => KIND_SET.has(symbol.kind.toLowerCase())).length;
  const routes = structure.routes ?? [];

  const eligible = new Set<CourseSubject>();
  if (files.length > 0) {
    eligible.add("introduction");
    eligible.add("prerequisites");
    eligible.add("files");
    eligible.add("contribution");
  }
  if (files.length > 1 && (structure.edges.length > 0 || files.length > 5)) eligible.add("architecture");
  if (
    routes.length > 0 ||
    any(files, /(^|\/)(main|index|app|server|entry|bootstrap|cli|init)\.[a-z0-9]+$|__main__\.py$/i)
  ) {
    eligible.add("initialization");
  }
  if (classLike > 0 || structure.symbols.length > 10) eligible.add("abstractions");
  if (structure.symbols.length > 0) eligible.add("functions-and-classes");
  if (classLike >= 2 && structure.edges.length >= 4) eligible.add("design-patterns");
  if (structure.calls.length > 0 || routes.length > 0) eligible.add("execution-flows");
  if (routes.length > 0) eligible.add("api-lifecycle");
  if (any(classifiers, /\b(sql|db|database|query|migration|schema|repository|entity|postgres|sqlite|prisma)\b/i) || any(files, /\.sql$/i)) {
    eligible.add("database");
  }
  if (any(classifiers, /\b(array|linked|list|tree|graph|heap|queue|stack|trie|hash|map|set)\b/i)) eligible.add("data-structures");
  if (any(classifiers, /\b(sort|search|dijkstra|bfs|dfs|parse|encode|decode|traverse|dynamic|memo|recursive|binary)\b/i)) {
    eligible.add("algorithms");
  }
  if (any(classifiers, /\b(math|matrix|tensor|vector|numeric|linalg|stat|prob|covar|correlation|integral|derivative|fft|solve|optim)\b/i)) {
    eligible.add("math");
  }
  if (any(classifiers, /\b(model|train|predict|neural|layer|embedding|gradient|optimizer|loss|dataset|tokenizer|transformer|torch|sklearn|tensorflow)\b/i)) {
    eligible.add("ml-pipelines");
  }
  if (any(classifiers, /(async|await|thread|mutex|semaphore|concurrent|parallel|worker|promise|goroutine|channel)/i)) {
    eligible.add("concurrency");
  }
  if (any(classifiers, /(error|exception|throw|catch|retry|recover|panic|fail)/i)) eligible.add("error-handling");
  if (any(files, /(^|\/)(tests?|__tests__|spec)\/|(_test|\.test|\.spec)\./i)) eligible.add("testing");
  if (structure.files.some((file) => (file.fanIn ?? 0) >= 2) || structure.edges.length > 5) eligible.add("extension-points");

  return COURSE_SUBJECTS.filter((subject) => eligible.has(subject));
}

/** Remove lessons whose subject the structure does not justify. */
export function filterEligible<T extends { subject: CourseSubject }>(lessons: T[], eligible: ReadonlySet<CourseSubject>): T[] {
  return lessons.filter((lesson) => eligible.has(lesson.subject));
}
