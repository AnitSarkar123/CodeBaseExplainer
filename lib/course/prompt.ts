import type { JsonSchema } from "../ai/client.ts";
import { COMPONENT_KINDS, EDGE_KINDS, LESSON_SCHEMA_VERSION } from "../lesson/schema.ts";
import { SIM_TEMPLATES } from "../sim/schema.ts";
import { CLAIM_BASES, COURSE_SCHEMA_VERSION, COURSE_SUBJECTS, DIFFICULTIES } from "./schema.ts";
import type { LessonEvidence, OutlineEvidence } from "./evidence.ts";

// Prompts and JSON contracts for the course pipeline. The outline is designed
// repo-first: only subjects the stored structure can justify appear, with
// scopes that must resolve. Each lesson then gets its own scoped evidence.

export const COURSE_OUTLINE_SYSTEM = `You design a repository-specific course from its parser-verified structure and existing documentation.

Rules:
- Design the course around THIS repository. Select only subjects the evidence justifies: if the structure shows no routes, there is no API-lifecycle lesson; no database symbols, no database lesson. Never pad the course with generic lessons.
- Order modules from introductory architecture to advanced implementation detail. The first module orients a new reader; later lessons go deeper.
- Aim for 6 to 14 high-value lessons total (hard maximum 16). A smaller course with real depth beats a long one with repetition.
- Every lesson has a stable id (lowercase-kebab), a subject from the allowed list, a difficulty, a one-sentence summary, and a "scope" naming the real directories, files and symbols it covers. Every path and symbol in a scope must appear in the evidence, copied exactly.
- "prerequisites" lists ids of earlier lessons in this course (or an empty array).
- Avoid two lessons with the same subject and overlapping scope.
- "technologies" lists only what the evidence supports: projects detected and file types present.

Return JSON matching the schema.`;

const scopeSchema = {
  type: "object",
  properties: {
    dirs: { type: "array", items: { type: "string" } },
    files: { type: "array", items: { type: "string" } },
    symbols: { type: "array", items: { type: "string" } },
  },
  required: ["dirs", "files", "symbols"],
  additionalProperties: false,
};

export const COURSE_OUTLINE_SCHEMA: JsonSchema = {
  name: "course_outline",
  strict: true,
  schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      summary: { type: "string" },
      technologies: { type: "array", items: { type: "string" } },
      modules: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            summary: { type: "string" },
            lessons: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  title: { type: "string" },
                  subject: { type: "string", enum: [...COURSE_SUBJECTS] },
                  summary: { type: "string" },
                  difficulty: { type: "string", enum: [...DIFFICULTIES] },
                  scope: scopeSchema,
                  prerequisites: { type: "array", items: { type: "string" } },
                },
                required: ["id", "title", "subject", "summary", "difficulty", "scope", "prerequisites"],
                additionalProperties: false,
              },
            },
          },
          required: ["id", "title", "summary", "lessons"],
          additionalProperties: false,
        },
      },
    },
    required: ["title", "summary", "technologies", "modules"],
    additionalProperties: false,
  },
};

export function courseOutlineMessage(evidence: OutlineEvidence, mode: "standard" | "deep" | "exhaustive"): string {
  const depth =
    mode === "exhaustive"
      ? "Course depth: exhaustive — cover the main subsystems and the advanced topics the evidence justifies."
      : mode === "deep"
        ? "Course depth: deep — a thorough course with advanced lessons where the evidence supports them."
        : "Course depth: standard — a focused course of the highest-value lessons.";
  return [
    `Repository: ${evidence.repository.owner}/${evidence.repository.name} at ${evidence.commitSha.slice(0, 7)}`,
    `${evidence.fileCount} files, ${evidence.edgeCount} resolved import edges. Detected projects: ${evidence.projects.join(", ") || "none"}.`,
    depth,
    "",
    "Stored structure (the complete evidence — do not reference anything outside it):",
    JSON.stringify(evidence, null, 1),
  ].join("\n");
}

export const COURSE_DOCUMENT_SYSTEM = `You write the teaching material for one lesson of a repository course (no visual scene — that is produced separately).

Rules:
- Explain the intuitive idea in plain language first (introduction), then the precise technical explanation (technical). Be accurate; never invent behaviour or files.
- objectives: 2 to 5 short statements of what the learner will be able to do.
- prerequisites: short human-readable items (concepts, not ids) the learner should already know.
- claims: the factual statements the technical explanation makes. Label each with a basis:
  - "static" when the stored structure (imports, symbols, routes, file list) proves it;
  - "runtime" when it is a possible execution path the structure suggests but does not prove;
  - "simplified" when it is a deliberate teaching model that simplifies the real code.
- misconceptions: 1 to 3 common wrong beliefs, each with the correction.
- review: 1 to 3 short questions with concise answers.
- exercises: 1 to 2 multiple-choice questions, each with 2 to 4 options, the index of the correct option, and an explanation.
- sources: the real files (and optional symbols) this lesson rests on, copied exactly from the evidence. A source symbol must be declared in that file.
- Write for a developer seeing this repository for the first time. No praise, no grading, no marketing.

Return JSON matching the schema.`;

export const COURSE_DOCUMENT_SCHEMA: JsonSchema = {
  name: "course_lesson_document",
  strict: true,
  schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      subject: { type: "string", enum: [...COURSE_SUBJECTS] },
      difficulty: { type: "string", enum: [...DIFFICULTIES] },
      summary: { type: "string" },
      objectives: { type: "array", items: { type: "string" } },
      prerequisites: { type: "array", items: { type: "string" } },
      introduction: { type: "string" },
      technical: { type: "string" },
      claims: {
        type: "array",
        items: {
          type: "object",
          properties: { text: { type: "string" }, basis: { type: "string", enum: [...CLAIM_BASES] } },
          required: ["text", "basis"],
          additionalProperties: false,
        },
      },
      misconceptions: {
        type: "array",
        items: {
          type: "object",
          properties: { misconception: { type: "string" }, correction: { type: "string" } },
          required: ["misconception", "correction"],
          additionalProperties: false,
        },
      },
      review: {
        type: "array",
        items: {
          type: "object",
          properties: { question: { type: "string" }, answer: { type: "string" } },
          required: ["question", "answer"],
          additionalProperties: false,
        },
      },
      exercises: {
        type: "array",
        items: {
          type: "object",
          properties: {
            question: { type: "string" },
            options: { type: "array", items: { type: "string" } },
            correct: { type: "number" },
            explanation: { type: "string" },
          },
          required: ["question", "options", "correct", "explanation"],
          additionalProperties: false,
        },
      },
      sources: {
        type: "array",
        items: {
          type: "object",
          properties: {
            path: { type: "string" },
            symbol: { type: "string" },
            lines: { type: "array", items: { type: "number" } },
          },
          required: ["path"],
          additionalProperties: false,
        },
      },
    },
    required: [
      "title",
      "subject",
      "difficulty",
      "summary",
      "objectives",
      "prerequisites",
      "introduction",
      "technical",
      "claims",
      "misconceptions",
      "review",
      "exercises",
      "sources",
    ],
    additionalProperties: false,
  },
};

export const COURSE_SCENE_SYSTEM = `You design the interactive visual scene (LessonScene v1) for one lesson of a repository course.

Rules:
- nodes: 3 to 8 components using the semantic component kinds. Give each node "paths" listing the real evidence files it stands for. The node "label" is short; "detail" is one grounded sentence.
- edges: include an edge ONLY when the evidence's imports list connects the two nodes' files; label such edges "basis": "static". A conceptual connection that the imports do not show must be labelled "runtime" or "simplified". Never claim a static edge that is not in the import list. A static edge requires both nodes to have paths.
- steps: 3 to 5. Each step narrates one beat (title, body of at most 25 words, insight of at most 20 words) and carries 1 to 3 timeline actions, each with kind, at (0..1) and optional duration:
  - highlight { nodes: [id] }
  - flow { edges: [id], packets?: number }
  - state { node: id, state: string }
  - variable { name: string, value: JSON }
  - object { title: string, fields: [{ name: string, value: JSON, type?: string }] }
  - stack { op: "push" | "pop", frame?: { name: string, args?: JSON[], line?: number } }
  - transform { description: string, input: JSON, output: JSON }
  - source { path: string, lines: [start, end] }
  - branch { condition: string, taken: boolean }
  - loop { iteration: number, of?: number }
  - text { text: string }
  Every node and edge id must exist; use no other action kinds.
- every step has "source": { path, lines } pointing at a real evidence file.
- the scene "id" must equal the lesson id given below; "version": 1.
- code.path must be a real evidence file.
- Optional interactive simulation: when the lesson fits one of these deterministic templates — array-search, sort, recursion, swap-vars, expression, graph-bfs, tree-traversal, api-flow, db-transaction, queue-process, concurrency, async-chain, matrix-multiply, softmax, gradient-descent — add a "simulation" object: { version: 1, template, title, provenance: "illustrative" | "conceptual", note, inputs: [{ id, label, kind: "number" | "select" | "text" | "toggle", default, min, max, step, options }], params, bind: { role: sceneNodeId } }. The template runs in the learner's browser from those inputs, so never put repository-specific code in it. Use provenance "illustrative" for a template based on the lesson's real structure, or "conceptual" when the repository behaviour can only be shown as a simplified model. The scene still needs its nodes, edges and at least one step.
- The scene teaches the lesson's content; keep it compact and readable: 3 to 5 nodes, 3 to 5 steps, 2 to 3 actions per step, short titles and one-sentence body/insight. Aim for a whole JSON under ~2500 tokens.

Return JSON matching the schema.`;

const actionSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["highlight", "flow", "state", "variable", "object", "stack", "transform", "source", "branch", "loop", "text"] },
    at: { type: "number" },
    duration: { type: "number" },
  },
  required: ["kind", "at"],
  additionalProperties: true,
};

const nodeSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    component: { type: "string", enum: [...COMPONENT_KINDS] },
    detail: { type: "string" },
    paths: { type: "array", items: { type: "string" } },
    state: { type: "string" },
  },
  required: ["id", "label", "component"],
  additionalProperties: true,
};

const edgeSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    label: { type: "string" },
    kind: { type: "string", enum: [...EDGE_KINDS] },
    condition: { type: "string" },
    branch: { type: "string", enum: ["true", "false"] },
    basis: { type: "string", enum: ["static", "runtime", "simplified"] },
  },
  required: ["id", "from", "to"],
  additionalProperties: true,
};

const simulationSchema = {
  type: "object",
  properties: {
    version: { type: "number" },
    template: { type: "string", enum: [...SIM_TEMPLATES] },
    title: { type: "string" },
    provenance: { type: "string", enum: ["illustrative", "conceptual"] },
    note: { type: "string" },
    inputs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          label: { type: "string" },
          kind: { type: "string", enum: ["number", "select", "text", "toggle"] },
          default: {},
          min: { type: "number" },
          max: { type: "number" },
          step: { type: "number" },
          options: { type: "array", items: { type: "string" } },
        },
        required: ["id", "label", "kind", "default"],
        additionalProperties: false,
      },
    },
    params: { type: "object" },
    bind: { type: "object" },
  },
  required: ["version", "template", "title", "provenance", "inputs"],
  additionalProperties: true,
};

const sceneSchema: JsonSchema = {
  name: "lesson_scene",
  strict: true,
  schema: {
    type: "object",
    properties: {
      version: { type: "number", enum: [LESSON_SCHEMA_VERSION] },
      id: { type: "string" },
      title: { type: "string" },
      module: { type: "string" },
      summary: { type: "string" },
      minutes: { type: "number" },
      groups: { type: "array", items: { type: "object" } },
      nodes: { type: "array", items: nodeSchema },
      edges: { type: "array", items: edgeSchema },
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            body: { type: "string" },
            insight: { type: "string" },
            duration: { type: "number" },
            actions: { type: "array", items: actionSchema },
            source: {
              type: "object",
              properties: { path: { type: "string" }, lines: { type: "array", items: { type: "number" } } },
              required: ["path", "lines"],
              additionalProperties: false,
            },
          },
          required: ["id", "title", "body", "actions"],
          additionalProperties: true,
        },
      },
      code: {
        type: "object",
        properties: { path: { type: "string" }, language: { type: "string" }, source: { type: "string" } },
        required: ["path", "language"],
        additionalProperties: true,
      },
      simulation: simulationSchema,
    },
    required: ["version", "id", "title", "module", "summary", "groups", "nodes", "edges", "steps"],
    additionalProperties: true,
  },
};

export { sceneSchema as COURSE_SCENE_SCHEMA };

export function courseLessonMessage(evidence: LessonEvidence): string {
  const { plan } = evidence;
  return [
    `Repository: ${evidence.repository.owner}/${evidence.repository.name} at ${evidence.commitSha.slice(0, 7)}`,
    `Lesson id: ${plan.id}`,
    `Lesson title: ${plan.title}`,
    `Subject: ${plan.subject} · difficulty: ${plan.difficulty}`,
    `Plan summary: ${plan.summary}`,
    `Prerequisite lessons: ${plan.prerequisites.length > 0 ? plan.prerequisites.join(", ") : "none"}`,
    "",
    "Evidence (only these files, symbols, imports and routes exist for this lesson):",
    JSON.stringify(
      {
        files: evidence.files,
        imports: evidence.imports,
        routes: evidence.routes,
        symbols: evidence.symbols,
        wiki: evidence.wiki,
      },
      null,
      1,
    ),
  ].join("\n");
}

export function courseSceneMessage(evidence: LessonEvidence, document: { title: string; summary: string; objectives: string[]; technical: string }): string {
  return [
    courseLessonMessage(evidence),
    "",
    "Lesson to illustrate:",
    JSON.stringify({ title: document.title, summary: document.summary, objectives: document.objectives, technical: document.technical }, null, 1),
  ].join("\n");
}

export const COURSE_LESSON_CORRECTION = `Your previous JSON did not pass validation. Fix every problem listed, using only the evidence given. Return the complete corrected JSON.

Problems:
`;

export const COURSE_VERIFY_SYSTEM = `You verify the factual claims of a generated lesson against the evidence bundle it was written from.

Only check claims labelled "static": each must be supported by the evidence (files, symbols, imports, routes). Claims labelled "runtime" or "simplified" are never listed.

Report every static claim the evidence does not support. Be strict: plausible is not supported. If all are supported, return an empty list.`;

export const COURSE_VERIFY_SCHEMA: JsonSchema = {
  name: "lesson_claim_verdicts",
  strict: true,
  schema: {
    type: "object",
    properties: {
      unsupported: {
        type: "array",
        items: {
          type: "object",
          properties: { claim: { type: "string" }, reason: { type: "string" } },
          required: ["claim", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["unsupported"],
    additionalProperties: false,
  },
};

export function courseVerifyMessage(evidence: LessonEvidence, lesson: unknown): string {
  return [
    "Evidence bundle:",
    JSON.stringify(evidence, null, 1),
    "",
    "Lesson to verify (claims only):",
    JSON.stringify({ claims: (lesson as { claims?: unknown }).claims ?? [] }, null, 1),
  ].join("\n");
}

export const COURSE_SCHEMA_VERSION_TAG = COURSE_SCHEMA_VERSION;
