import { MODEL_ROLES } from "../roles.ts";
import type { EdgeKind } from "../parser/types.ts";
import type { JsonSchema } from "./client.ts";

// What each task hands the model, and the words it's handed in. Everything a
// prompt mentions is in these inputs, and every path in them came from the
// parser's stored files and edges. The model is never asked to find a
// connection, only to explain the ones it's given.

// Bump when a prompt's wording changes: it's part of every cache key, so old
// answers stop matching rather than being served for a question no longer asked.
export const PROMPT_VERSION = 1;

export type NeighbourFacts = {
  path: string;
  /** Convention's role, or the model's label; null when neither has one. */
  role: string | null;
  exports: string[];
  kinds: EdgeKind[];
  typeOnly: boolean;
};

export type FileInput = {
  path: string;
  /** sha256 of the parsed contents: the source is keyed by this, not sent in the key. */
  hash: string;
  role: string | null;
  reachedBy: string | null;
  exports: string[];
  /** Every file it imports, sorted by path. */
  imports: NeighbourFacts[];
  /** Every file importing it, sorted by path. */
  importedBy: NeighbourFacts[];
};

export type FolderFile = { path: string; hash: string; role: string | null; exports: string[]; fanIn: number; fanOut: number };

export type FolderInput = {
  dir: string;
  /** Every file folded into the folder, sorted by path. */
  files: FolderFile[];
  /** Distinct outside → inside imports, sorted. */
  incoming: { from: string; to: string }[];
  /** Distinct inside → outside imports, sorted. */
  outgoing: { from: string; to: string }[];
};

export type ClassifyInput = {
  path: string;
  hash: string;
  exports: string[];
  imports: { path: string; role: string | null }[];
  importedBy: { path: string; role: string | null }[];
};

// Wiki generation input
export type WikiInput = {
  analysisId: string;
  repository: { owner: string; name: string };
  commitSha: string;
  files: Array<{ path: string; role: string | null; exports: string[]; fanIn: number; fanOut: number }>;
  edges: Array<{ source: string; target: string; kind: EdgeKind }>;
  routes: Array<{ file: string; method: string; pattern: string }>;
  symbols: Array<{ name: string; kind: string; file: string; signature: string }>;
  callGraph: Array<{ caller: string; callee: string }>;
  insights: {
    cycles: Array<{ files: string[]; members: number }>;
    unimported: string[];
    heavilyImported: Array<{ path: string; fanIn: number }>;
    longFiles: Array<{ path: string; lines: number }>;
  };
};

// Sectioned wiki generation (phase 17). One bundle per section; the section's
// content hash is taken over exactly this, so unchanged evidence reuses the
// stored section instead of paying for a model call.
export type SectionBundle = {
  repository: { owner: string; name: string };
  commitSha: string;
  template: TemplateIdTag;
  mode: string;
  dir: string | null;
  /** The subsystem's own files, with the symbols stored in them. */
  files: Array<{ path: string; fanIn: number; fanOut: number; symbols: Array<{ name: string; kind: string; signature: string; range?: { start: number; end: number } }> }>;
  /** Imports inside the subsystem, and the imports crossing its boundary. */
  internalEdges: Array<{ source: string; target: string }>;
  incoming: Array<{ source: string; target: string }>;
  outgoing: Array<{ source: string; target: string }>;
  routes: Array<{ file: string; method: string; pattern: string }>;
  calls: Array<{ caller: string; callee: string }>;
  /** Synthesis sections only: the stored summaries this section consumes. */
  summaries: Array<{ sectionPath: string; title: string; files: string[]; body: string }>;
  /** Synthesis sections only: repository-wide facts, same shapes as WikiInput. */
  insights: WikiInput["insights"];
  /** Row counts the parser stored, so a synthesis section can state scale. */
  counts: { files: number; edges: number; routes: number; symbols: number; calls: number };
  projects: string[];
};

// Only the template ids that reach a prompt; keeps prompts.ts free of the
// selection module's internals.
export type TemplateIdTag = string;

// Lesson generation input
export type LessonInput = {
  topic: string;
  concept: "algorithm" | "pattern" | "data_flow" | "architecture";
  difficulty: "beginner" | "intermediate" | "advanced";
  files: Array<{ path: string; role: string | null; exports: string[]; source: string }>;
  symbols: Array<{ name: string; kind: string; file: string; signature: string }>;
  callGraph: Array<{ caller: string; callee: string }>;
};

// Chat input
export type ChatInput = {
  question: string;
  repository: { owner: string; name: string };
  commitSha: string;
  currentSelection: { kind: "file" | "folder"; path: string } | null;
  conversationHistory: Array<{ role: "user" | "assistant"; content: string; citations?: string[] }>;
  availableTools: string[];
};

// Verification input
export type VerifyInput = {
  claim: string;
  citations: Array<{ type: "file" | "symbol"; path: string; excerpt: string }>;
  repository: { owner: string; name: string };
  commitSha: string;
};

// The pane is narrow: headings would cut a few short paragraphs into labelled
// fragments. Forbidding formatting outright doesn't hold, so a small subset is
// permitted and the pane renders exactly that subset.
const FORMAT = `Formatting: plain paragraphs. You may use only three kinds of formatting: inline code in backticks, bullet lists with lines starting "- ", and bold with **double asterisks**. No headings, numbered lists, tables, links, italics or code blocks.`;

const HONESTY = `The lists of imports and importers were resolved by a parser and are complete: they are the only connections that exist. Never mention a file that isn't named in the input, and never suggest a connection the input doesn't list. Write every repository path in full, exactly as given, inside backticks. Describe what the code does; don't grade it, rate it, or suggest improvements.`;

export const EXPLAIN_FILE_SYSTEM = `You explain one file of a TypeScript or JavaScript repository to a developer reading the repository for the first time.

You're given the file's source, and every file it imports and every file that imports it, each with its role and the names it exports. Say what this file does and what part it plays between the files that depend on it and the files it depends on. Two or three short paragraphs; a short bullet list only if it genuinely helps. Refer to neighbours by path where it helps the reader, not as an exhaustive inventory.

${HONESTY}

${FORMAT}`;

export const EXPLAIN_FOLDER_SYSTEM = `You explain one folder of a TypeScript or JavaScript repository to a developer reading the repository for the first time.

The question is about the folder as a whole, not any single file in it: what kind of code lives here and what the files have in common, and why files outside point at it, meaning which of its files are imported from outside and what imports them. If little or nothing outside imports it, say so and say what it depends on instead. Two or three short paragraphs; a short bullet list only if it genuinely helps.

${HONESTY}

${FORMAT}`;

export const CLASSIFY_SYSTEM = `You label one file of a TypeScript or JavaScript repository that no framework convention identified. Choose the single role that best describes it from: ${MODEL_ROLES.join(", ")}. Answer "none" if none of them clearly fits. Use its path, the names it exports, its source, and the roles of the files around it. Answer only with the JSON the schema asks for.`;

// Wiki generation prompts
export const WIKI_SYSTEM = `You are a technical writer creating comprehensive documentation for a software repository. Your audience is developers who need to understand the codebase architecture, key flows, and how to work with it.

You are given the complete parsed structure of the repository: files, imports, routes, symbols, call graph, and architectural insights. Generate a well-structured markdown document with the following sections:

1. **Overview** — What this repository does, its primary purpose, and tech stack.
2. **Architecture** — High-level component diagram description, service boundaries, data flows.
3. **Module Catalog** — Key modules/folders, their responsibilities, and public APIs.
4. **Key Flows** — Important request/response flows, entry points, and critical paths.
5. **Data Models** — Core entities, DTOs, schemas, and their relationships.
6. **API Reference** — Endpoints, methods, parameters, and response formats.
7. **Dependency Insights** — Cycles, heavily imported modules, unimported files, long files.
8. **Getting Started** — How to run, test, and develop.

Guidelines:
- Every factual claim MUST be grounded in the provided data. Use citations like [[file:path]] or [[symbol:name]].
- If something isn't in the provided data, don't invent it — say "not documented in parsed structure".
- Be concise but complete. Use the permitted formatting: inline code, bullet lists, bold.
- Cross-reference between sections using the citation format.
- The output is markdown that will be rendered in a developer tool.`;

export const WIKI_USER_TEMPLATE = `Repository: {owner}/{name} at {commitSha}

Files ({fileCount}):
{fileList}

Routes ({routeCount}):
{routeList}

Symbols ({symbolCount}):
{symbolList}

Call Graph Edges ({callGraphCount}):
{callGraphList}

Insights:
- Cycles: {cycleCount}
- Unimported files: {unimportedCount}
- Heavily imported: {heavilyImportedCount}
- Long files (>1000 lines): {longFileCount}

Generate the complete wiki documentation as markdown.`;

export const LESSON_SYSTEM = `You are an expert computer science educator creating interactive, step-by-step lessons for developers learning from real codebases. Your lessons combine code explanation with visual execution tracing.

You are given a specific topic, concept type, difficulty level, and the relevant source code with symbols and call graph. Create a structured lesson with the following:

1. **Learning Objectives** — What the learner will understand by the end.
2. **Prerequisites** — What they should know before starting.
3. **Lesson Steps** — Ordered steps, each with:
   - Title
   - Code snippet (highlighted, focused)
   - Explanation (2-3 paragraphs, grounded in the actual code)
   - State visualization hint (memory, call stack, graph, or custom)
   - Key takeaway
4. **Simulation Config** — For algorithm visualizations: input data, step-by-step state transitions.
5. **Exercises** — 2-3 practice problems with hints.

Guidelines:
- Every code reference must cite the actual file: [[file:path]].
- Explain not just WHAT the code does, but WHY and HOW it fits the larger system.
- For algorithms: trace through with concrete example inputs.
- For patterns: show the problem it solves and alternatives considered.
- For data flows: trace a request from entry to response.
- Difficulty calibration:
  - Beginner: Explain syntax, basic concepts, one file at a time.
  - Intermediate: Explain design decisions, trade-offs, multi-file interactions.
  - Advanced: Explain architectural implications, performance, extensibility.
- Use permitted formatting: inline code, bullet lists, bold.`;

export const LESSON_USER_TEMPLATE = `Topic: {topic}
Concept: {concept}
Difficulty: {difficulty}

Files:
{fileList}

Symbols:
{symbolList}

Call Graph:
{callGraphList}

Create a complete lesson with steps, simulation config, and exercises.`;

export const CHAT_SYSTEM = `You are an AI assistant helping a developer understand a codebase. You have access to tools that let you explore the repository's actual parsed structure.

Available tools:
- graph_walk(direction, depth, start) — Walk the dependency graph (blast radius or dependency chain)
- symbol_lookup(name, kind?) — Find symbol definitions, references, callers
- code_fetch(paths[]) — Fetch source code for specific files
- verify_claim(claim, citations[]) — Fact-check a claim against the parsed graph

Rules:
1. ALWAYS use tools to look up facts before answering. Never guess.
2. Every factual claim in your answer MUST include a citation: [[file:path]] or [[symbol:name]].
3. If a tool returns no results, say so — don't invent.
4. Be concise. Two or three short paragraphs max unless the user asks for more.
5. Use permitted formatting: inline code, bullet lists, bold.
6. If the user asks a follow-up, continue from the established context.

Your goal: Help the developer understand the codebase by grounding every answer in verified structure.`;

export const VERIFY_SYSTEM = `You are a fact-checker verifying claims about a codebase against its actual parsed structure.

You are given a claim and a set of citations (file excerpts and symbol definitions). Determine if the claim is:
- **SUPPORTED** — The citations directly confirm the claim.
- **PARTIALLY_SUPPORTED** — The citations confirm part but not all, or are ambiguous.
- **CONTRADICTED** — The citations contradict the claim.
- **UNVERIFIABLE** — The citations don't contain enough information to judge.

Respond with a JSON object:
{
  "verdict": "SUPPORTED" | "PARTIALLY_SUPPORTED" | "CONTRADICTED" | "UNVERIFIABLE",
  "reasoning": "Brief explanation of why",
  "missing_evidence": ["What additional evidence would be needed"]
}

Be strict. A claim that sounds plausible but isn't in the citations is UNVERIFIABLE.`;

export function explainFileMessage(input: FileInput, source: string): string {
  return [
    `File: ${input.path}`,
    `Role: ${input.role ?? "not identified"}`,
    input.reachedBy ? `Also reached by: ${input.reachedBy}` : null,
    `Exports: ${input.exports.length ? input.exports.join(", ") : "nothing named"}`,
    "",
    `It imports ${input.imports.length} ${input.imports.length === 1 ? "file" : "files"}:`,
    ...neighbourLines(input.imports),
    "",
    `It is imported by ${input.importedBy.length} ${input.importedBy.length === 1 ? "file" : "files"}:`,
    ...neighbourLines(input.importedBy),
    "",
    `Source of ${input.path}:`,
    "<<<",
    source,
    ">>>",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function explainFolderMessage(input: FolderInput): string {
  const importers = new Map<string, number>();
  for (const e of input.incoming) importers.set(e.to, (importers.get(e.to) ?? 0) + 1);
  const outside = new Set(input.incoming.map((e) => e.from));
  return [
    `Folder: ${input.dir === "." ? "(repository root)" : `${input.dir}/`}`,
    `${input.files.length} ${input.files.length === 1 ? "file" : "files"}, ${outside.size} outside ${outside.size === 1 ? "file imports" : "files import"} into it.`,
    "",
    "Files in it (role; exports; imported by N files anywhere; imports N files):",
    ...input.files.map(
      (f) =>
        `- ${f.path} (${f.role ?? "no role"}; ${f.exports.length ? f.exports.join(", ") : "no named exports"}; imported by ${f.fanIn}; imports ${f.fanOut}${importers.has(f.path) ? `; ${importers.get(f.path)} of its importers are outside the folder` : ""})`,
    ),
    "",
    `Imports into it from outside (${input.incoming.length}):`,
    ...(input.incoming.length ? input.incoming.map((e) => `- ${e.from} → ${e.to}`) : ["- none"]),
    "",
    `Imports from it to outside (${input.outgoing.length}):`,
    ...(input.outgoing.length ? input.outgoing.map((e) => `- ${e.from} → ${e.to}`) : ["- none"]),
  ].join("\n");
}

export function classifyMessage(input: ClassifyInput, excerpt: string): string {
  const line = (n: { path: string; role: string | null }) => `- ${n.path}${n.role ? ` (${n.role})` : ""}`;
  return [
    `File: ${input.path}`,
    `Exports: ${input.exports.length ? input.exports.join(", ") : "nothing named"}`,
    `Imports:`,
    ...(input.imports.length ? input.imports.map(line) : ["- none"]),
    `Imported by:`,
    ...(input.importedBy.length ? input.importedBy.map(line) : ["- none"]),
    "",
    "Start of its source:",
    "<<<",
    excerpt,
    ">>>",
  ].join("\n");
}

function neighbourLines(list: NeighbourFacts[]): string[] {
  if (list.length === 0) return ["- none"];
  return list.map((n) => {
    const marks = [
      n.role ?? "no role",
      n.exports.length ? `exports ${n.exports.join(", ")}` : "no named exports",
      ...n.kinds.filter((k) => k !== "import"),
      ...(n.typeOnly ? ["types only"] : []),
    ];
    return `- ${n.path} (${marks.join("; ")})`;
  });
}

// Sectioned wiki generation. One call per section; the section's evidence is
// the bundle, and nothing outside it may be claimed.

export const WIKI_SECTION_SYSTEM = `You write one page of a developer documentation wiki for a software repository, in the style of a generated code wiki: a short lead, then tightly structured subsections built from the stored facts.

You are given one evidence bundle: the stored, parser-verified facts about the part of the repository this page documents. Write the page from that evidence alone.

Page shape (follow it exactly):
0. Open the page with exactly this disclosure block, listing up to eight files from the bundle that the page draws on, one per line as a [[file:...]] marker:
<details>
<summary>Relevant source files</summary>

- [[file:path]]
</details>
Write the block verbatim, with no text before it.
1. A lead paragraph of two to four sentences, no heading, saying what this part of the repository is, what it does and where it sits. End it with a cross-reference sentence in the form "This page covers ... For ..., see <sibling section title>."
2. Then two to four "##" subsections. Give each a short, concrete heading that names the thing it explains (never "Introduction", "Overview" or "Conclusion"). One to three short paragraphs per subsection. Use "###" for a sub-topic inside one of them, not for a new section.
3. After a subsection's content, add one line listing the evidence it rests on, like: Sources: [path:12-40], [path:7-19]. Use the exact bundle path and the line range the bundle gives for that symbol (its "range"). When the bundle gives no range for a file, cite it as [[file:path]] instead. Never invent a line number.
4. Use lists where they carry the content:
   - bullet lists for parts, responsibilities, entry points and files;
   - numbered lists for a sequence that follows a real chain in the evidence (a call chain, an import path, a request path);
   - a markdown table when the evidence compares several things of the same shape (kind | file | responsibility, subsystem | depends on, method | route | file). Keep tables narrow: at most four columns.
5. Close with a short "## Key files" list of at most six entries, each naming one file from the evidence and what it owns, each with its citation. Skip the list when the evidence names no files.

Writing rules:
- Be dense and concrete, like reference documentation: no praise, no grading, no recommendations, no "in this section we will".
- Prefer the repository's own names (files, symbols, directories, routes). Do not translate them into generic ones.
- When a subsection would only restate the one before it, drop it and refer to the other section by title instead of repeating it.
- Every factual sentence must end with exactly one label: [source] if the evidence you were given states it, [inferred] if you read it from several evidence entries without being told outright, [hypothetical] if you are generalising beyond the evidence. Say "not in the parsed structure" when the evidence is missing; absence is an answer, never a gap to fill.
- Cite what a claim rests on with [[file:path]] or [[symbol:name]] markers, exactly as the paths and names appear in the bundle. A citation must resolve to something in the bundle.
- Never mention a file, symbol, route or connection that is not in the bundle. An edge exists only if the bundle lists it.
- Output markdown: headings (##, ###), inline code in backticks, bullet lists starting "- ", numbered lists, bold with **double asterisks**, and tables. No links. No code blocks, and no mermaid: diagrams are generated separately from the stored graph and inserted by the reader.

If the user message carries a "Page outline", use exactly those "##" headings, in that order, and put the listed topic under each; do not add a heading the outline does not list.

Answer with the page body only, no preamble.`;

// Step one of a wiki page: the headings and what belongs under each, before
// any prose. Two calls give a page a DeepWiki-like shape without letting one
// long generation drift into a flat wall of text.
export const WIKI_OUTLINE_SYSTEM = `You plan the structure of one page of a generated code wiki. You are given an evidence bundle and nothing else.

Answer with JSON only: 2 to 5 headings, in reading order, from what this part is and where it sits, through how it is put together and how it behaves, to the concrete details (files, symbols, routes) a reader would look up.

Rules:
- Each heading is two to six words, concrete, and names things the bundle actually contains (a subsystem, a symbol, a route). Never "Introduction", "Overview", "Conclusion" or "Summary".
- Each topic is one sentence saying what belongs under that heading, naming the evidence it will use.
- Do not plan a heading the bundle has no evidence for. No file, symbol, route or connection that is not in the bundle.
`;

export const WIKI_OUTLINE_SCHEMA: JsonSchema = {
  name: "wiki_outline",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      headings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            heading: { type: "string" },
            topic: { type: "string" },
          },
          required: ["heading", "topic"],
        },
      },
    },
    required: ["headings"],
  },
};

const TEMPLATE_FOCUS: Record<string, string> = {
  overview: "What this repository is for, read off its entry points and structure. Open with the plain answer, then group the top-level parts into a bullet list. Name the primary language constructs the structure shows.",
  stack: "The detected projects and what the file categories say the stack is made of. Only name things the evidence names.",
  structure: "How the repository is laid out: the subsystem directories, their sizes, and which way the imports flow between them.",
  architecture: "The subsystems and the import edges between them: who depends on whom, where the fan-in concentrates, any cycles the insights report. A table of subsystem -> depends on reads well here.",
  modules: "Each subsystem in turn: what lives in it, what it exports to the rest, what it takes in. One short block per subsystem, each heading naming the directory.",
  "entry-points": "Where execution or requests enter the repository: the stored routes and the files they live in. If there are no routes, the section is not written.",
  flows: "Walk real resolved call chains from the call graph: caller to callee, along edges the parser resolved. Number the steps of one chain and name the chain members.",
  endpoints: "The stored routes one by one: method, pattern, file. Nothing about request bodies or responses — the structure does not store them.",
  "classes-functions": "The significant stored symbols by kind, with their files and signatures. Group by where they live; a table of kind | name | file is compact here.",
  patterns: "Recurring shapes the structure actually shows: shared extensions, shared roles, heavily imported files.",
  "data-structures": "The stored class, interface, type and enum declarations: names, files, signatures.",
  concurrency: "Only what the stored signatures show about async or promise usage. If it is thin, say so and keep it short.",
  background: "Only what symbols named for workers, queues, jobs, schedulers or cron suggest, cited to their files. If there is none, the section is not written.",
  "error-handling": "Only what the stored symbols suggest about error handling, cited to their files. If the evidence is thin, say so.",
  extension: "The files that at least three distinct other files depend on, and what would have to change to change their behaviour.",
  contributing:
    "A practical onboarding guide for a first-time contributor, not a CONTRIBUTING.md shell. Open with where to start reading (entry files, heavily imported files, the main subsystems). Then give several distinct contribution paths — e.g. fixing a bug in a named subsystem, adding a feature at an extension point, adding tests around the most-imported code, improving a subsystem's documentation — each naming the files and symbols to open first and how to check the change using what the structure shows. State plainly when setup commands or test tooling are not in the parsed structure instead of inventing them.",
  deployment: "Only what stored configuration and workflow files show. If there are none, the section is not written.",
};

export const WIKI_LESSON_READY = `Additionally, end the section with a short "Teaching hooks" bullet list: up to four things a learner should trace in the source to understand this part, each citing a file or symbol.`;

export function wikiSectionMessage(bundle: SectionBundle): string {
  const parts: string[] = [
    `Repository: ${bundle.repository.owner}/${bundle.repository.name} at ${bundle.commitSha}`,
    `Section template: ${bundle.template}`,
    "",
  ];
  if (bundle.dir !== null) parts.push(`This section documents the subsystem directory: ${bundle.dir === "." ? "(repository root)" : bundle.dir}/`);
  parts.push(`Focus: ${TEMPLATE_FOCUS[bundle.template] ?? "Document what the evidence shows."}`);
  if (bundle.mode === "exhaustive") parts.push(WIKI_LESSON_READY);
  parts.push("", "Evidence bundle:");
  parts.push(JSON.stringify(bundle, null, 1));
  return parts.join("\n");
}

export const WIKI_CORRECTION_SUFFIX = `A verifier checked the previous draft of this section against the same evidence and rejected the claims listed below. Rewrite the section so every rejected claim is either corrected against the evidence or removed. Keep the same rules and labels.

Rejected claims:
`;

export const WIKI_SECTION_VERIFY_SYSTEM = `You verify one section of generated documentation against the evidence bundle it was written from.

The section's factual sentences end with [source], [inferred] or [hypothetical]. Only [source] claims are checked: a [source] claim must be stated by the evidence bundle, and any [[file:path]] or [[symbol:name]] citation it makes must exist in the bundle. [inferred] and [hypothetical] claims are never verified and never listed.

For every [source] claim that the evidence does not state, or whose citation does not resolve, report it. Be strict: plausible is not stated. If every [source] claim is supported, the list is empty.

Respond only with the JSON the schema asks for.`;

export function wikiSectionVerifyMessage(bundle: SectionBundle, body: string, claimLimit: number | null): string {
  const parts = [
    "Evidence bundle:",
    JSON.stringify(bundle, null, 1),
    "",
    "Section to verify:",
    "<<<",
    body,
    ">>>",
  ];
  if (claimLimit !== null) {
    parts.push("", `Spot check only: verify the first ${claimLimit} [source] claims of the section and ignore the rest.`);
  }
  return parts.join("\n");
}

export type WikiClaimVerdicts = {
  failed: Array<{ claim: string; reason: string }>;
};
