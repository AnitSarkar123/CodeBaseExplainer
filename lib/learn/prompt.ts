import type { JsonSchema } from "../ai/client.ts";
import type { LearnEvidence } from "./evidence.ts";
import { LEARN_NODE_KINDS } from "./types.ts";

// The prompt and schema for Visual Learn generation. The evidence is the only
// thing the model may describe; anything outside it is dropped on the way in.

export const LEARN_SYSTEM = `You design short visual lessons that explain a real codebase from its parser-verified structure.

You are given the repository's stored structure: subsystem directories, the most imported files, the import counts between subsystems, and the named symbols in the hotspot files. Cover the whole repository: design as many lessons as the evidence supports, up to 8, one for each distinct subsystem or real path through the code. Use the repository's subsystem list so no area is left out.

Each lesson explains one real path through the repository:
- nodes: 4 to 7 components. Each node lists in "paths" one or more entries copied exactly from the evidence's "components" (subsystem directories or file paths). Give each a short label, a kind from the allowed list, and a one-sentence detail that says what it does, grounded in the evidence.
- edges: connections between nodes. Add an edge only when the evidence's import counts connect the two nodes' paths. Direction is importer -> imported. Never draw a connection the evidence does not show.
- steps: 4 to 7 narrative steps. Each step names the node ids and edge ids it lights up. Each step may set "symbol" to one symbol name from the "symbols" list of the lesson's codeFile (or "" for none).
- codeFile: one exact path from "Most imported files" — the lesson's source viewer shows this file.
- Every node path, edge and symbol must appear in the evidence. Never invent a file, symbol, behaviour or connection.

Write in plain, concrete English for a developer seeing the repository for the first time. No praise, no grading, no recommendations. Use the repository's own names.

Answer with the JSON the schema asks for and nothing else.`;

export const LEARN_SCHEMA: JsonSchema = {
  name: "learn_lessons",
  strict: true,
  schema: {
    type: "object",
    properties: {
      lessons: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            module: { type: "string" },
            summary: { type: "string" },
            minutes: { type: "integer" },
            codeFile: { type: "string" },
            nodes: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  label: { type: "string" },
                  kind: { type: "string", enum: [...LEARN_NODE_KINDS] },
                  paths: { type: "array", items: { type: "string" } },
                  detail: { type: "string" },
                },
                required: ["id", "label", "kind", "paths", "detail"],
                additionalProperties: false,
              },
            },
            edges: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  from: { type: "string" },
                  to: { type: "string" },
                  label: { type: "string" },
                },
                required: ["id", "from", "to", "label"],
                additionalProperties: false,
              },
            },
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  body: { type: "string" },
                  insight: { type: "string" },
                  nodes: { type: "array", items: { type: "string" } },
                  edges: { type: "array", items: { type: "string" } },
                  symbol: { type: "string" },
                },
                required: ["title", "body", "insight", "nodes", "edges", "symbol"],
                additionalProperties: false,
              },
            },
          },
          required: ["title", "module", "summary", "minutes", "codeFile", "nodes", "edges", "steps"],
          additionalProperties: false,
        },
      },
    },
    required: ["lessons"],
    additionalProperties: false,
  },
};

export function learnMessage(evidence: LearnEvidence): string {
  const lines: string[] = [
    `Repository: ${evidence.repository.owner}/${evidence.repository.name} at ${evidence.commitSha.slice(0, 7)}`,
    `${evidence.fileCount} files, ${evidence.edgeCount} resolved import edges.`,
    "",
    `Components (valid node paths):`,
    ...evidence.subsystems.map((subsystem) => `- ${subsystem.dir} — ${subsystem.files} files`),
    ...evidence.hotspots.map((file) => `- ${file.path}`),
    "",
    "Most imported files (the only valid codeFile values):",
    ...evidence.hotspots.map((file) => `- ${file.path} — imported by ${file.fanIn} files, imports ${file.fanOut}`),
    "",
    "Imports between subsystems (source → target, count):",
    ...(evidence.connections.length > 0
      ? evidence.connections.map((connection) => `- ${connection.from} → ${connection.to} (${connection.count})`)
      : ["- none"]),
    "",
    "Symbols in hotspot files:",
    ...evidence.symbols.map(
      (entry) => `- ${entry.file}: ${entry.names.map((symbol) => `${symbol.name} (${symbol.kind})`).join(", ")}`,
    ),
  ];
  return lines.join("\n");
}
