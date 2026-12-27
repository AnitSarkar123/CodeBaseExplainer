import { createHash } from "node:crypto";
import { isModelRole, MODEL_ROLES, type ModelRole } from "../roles.ts";
import { traceable } from "langsmith/traceable";
import {
  getAiClient,
  traceConfig,
  type ChatCompletionOptions,
  type JsonSchema,
} from "./client.ts";
import {
  CLASSIFY_SYSTEM,
  classifyMessage,
  EXPLAIN_FILE_SYSTEM,
  EXPLAIN_FOLDER_SYSTEM,
  explainFileMessage,
  explainFolderMessage,
  PROMPT_VERSION,
  type ClassifyInput,
  type FileInput,
  type FolderInput,
} from "./prompts.ts";
import { getActiveProvider, getAiConfig, getModelConfig } from "./config.ts";

// The model calls, each behind its cache. The cache read is the first thing
// inside the traced function, so a hit is still a recorded run, one with no
// model call in it, and a broken cache is visible as a trace full of calls.

// Mirrors the `task` check constraint on `ai_cache`; widening this requires the
// migration that widens the constraint, or a cache write fails at the database.
export type Task = "explain-file" | "explain-folder" | "classify-file";

export type Cache = {
  read: (key: string) => Promise<string | null>;
  write: (entry: { key: string; task: Task; model: string; body: string }) => Promise<void>;
};

export type Explanation = { body: string; model: string; cached: boolean };

// The source is only fetched on a miss: a hit answers from the stored hash alone.
export type SourceOf = () => Promise<string>;

// The largest file the parser reads is well under this; it's a backstop
// against an unexpectedly huge prompt, and the model is told when it applies.
const MAX_SOURCE_CHARS = 120_000;
const EXCERPT_LINES = 60;

export function cacheKey(task: Task, model: string, input: unknown): string {
  return createHash("sha256").update(JSON.stringify({ task, version: PROMPT_VERSION, model, input })).digest("hex");
}

type ModelRoleName = "explain" | "classify" | "agent" | "wiki" | "lesson" | "verify";

function modelFor(role: ModelRoleName): string {
  // getAiClient() is what loads and validates the config into the singleton;
  // reading getAiConfig() first would see null on the first request.
  getAiClient();
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const provider = getActiveProvider(config);
  switch (role) {
    case "explain":
      return provider.explainModel;
    case "classify":
      return provider.classifyModel;
    case "agent":
      return provider.agentModel;
    case "wiki":
      return provider.wikiModel;
    case "lesson":
      return provider.lessonModel;
    case "verify":
      return provider.verifyModel;
  }
}

/**
 * Only send reasoning and verbosity knobs the model actually accepts; many
 * providers reject unknown parameters outright rather than ignoring them.
 */
function tuningFor(model: string): Pick<ChatCompletionOptions, "reasoningEffort" | "verbosity"> {
  getAiClient();
  const config = getAiConfig();
  if (!config) throw new Error("AI config not loaded");
  const capabilities = getModelConfig(config, model).capabilities;
  const tuning: Pick<ChatCompletionOptions, "reasoningEffort" | "verbosity"> = {};
  if (capabilities.supportsReasoningEffort) tuning.reasoningEffort = "low";
  if (capabilities.supportsVerbosity) tuning.verbosity = "low";
  return tuning;
}

export async function explainFile(input: FileInput, deps: { cache: Cache; source: SourceOf }): Promise<Explanation> {
  const model = modelFor("explain");
  const run = traceable(async (question: FileInput): Promise<Explanation> => {
    const key = cacheKey("explain-file", model, question);
    const hit = await deps.cache.read(key);
    if (hit !== null) return { body: hit, model, cached: true };
    const body = await complete(model, EXPLAIN_FILE_SYSTEM, explainFileMessage(question, capped(await deps.source())));
    await deps.cache.write({ key, task: "explain-file", model, body });
    return { body, model, cached: false };
  }, traceConfig("explain-file"));
  return run(input);
}

export async function explainFolder(input: FolderInput, deps: { cache: Cache }): Promise<Explanation> {
  const model = modelFor("explain");
  const run = traceable(async (question: FolderInput): Promise<Explanation> => {
    const key = cacheKey("explain-folder", model, question);
    const hit = await deps.cache.read(key);
    if (hit !== null) return { body: hit, model, cached: true };
    const body = await complete(model, EXPLAIN_FOLDER_SYSTEM, explainFolderMessage(question));
    await deps.cache.write({ key, task: "explain-folder", model, body });
    return { body, model, cached: false };
  }, traceConfig("explain-folder"));
  return run(input);
}

// "none" is a real answer, and cached like any other: the model wasn't made
// to pick something when nothing fits, and the file stays unclassified.
const NONE = "none";

const FILE_ROLE_SCHEMA: JsonSchema = {
  name: "file_role",
  strict: true,
  schema: {
    type: "object",
    properties: { role: { type: "string", enum: [...MODEL_ROLES, NONE] } },
    required: ["role"],
    additionalProperties: false,
  },
};

export async function classifyFile(
  input: ClassifyInput,
  deps: { cache: Cache; source: SourceOf },
): Promise<{ role: ModelRole | null; cached: boolean }> {
  const model = modelFor("classify");
  const run = traceable(async (question: ClassifyInput): Promise<{ role: ModelRole | null; cached: boolean }> => {
    const key = cacheKey("classify-file", model, question);
    const hit = await deps.cache.read(key);
    if (hit !== null) return { role: parseRole(hit), cached: true };
    const excerpt = (await deps.source()).split("\n").slice(0, EXCERPT_LINES).join("\n");

    // The client degrades this to `json_object` plus a schema instruction when
    // the provider can't enforce a schema, so asking is always correct.
    const options: ChatCompletionOptions = {
      model,
      messages: [
        { role: "system", content: CLASSIFY_SYSTEM },
        { role: "user", content: classifyMessage(question, excerpt) },
      ],
      responseFormat: { type: "json_schema", json_schema: FILE_ROLE_SCHEMA },
      ...tuningFor(model),
    };

    const response = await getAiClient().complete(options);
    const answer = readRole(response.choices[0]?.message.content ?? null);
    // Parsed before caching, so a refused answer is never stored and served.
    const role = parseRole(answer);
    await deps.cache.write({ key, task: "classify-file", model, body: answer });
    return { role, cached: false };
  }, traceConfig("classify-file"));
  return run(input);
}

function parseRole(answer: string): ModelRole | null {
  if (answer === NONE) return null;
  // Structural roles aren't in the schema, but the answer is checked rather
  // than trusted: convention alone decides what's routable.
  if (!isModelRole(answer)) throw new Error(`The model answered the role "${answer}", which it isn't allowed to give`);
  return answer;
}

function readRole(content: string | null): string {
  if (!content) throw new Error("The model returned no role");
  const parsed: unknown = JSON.parse(content);
  const role: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "role") : undefined;
  if (typeof role !== "string") throw new Error(`The model's answer had no role: ${content}`);
  return role;
}

async function complete(model: string, system: string, user: string): Promise<string> {
  const options: ChatCompletionOptions = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    ...tuningFor(model),
  };
  const response = await getAiClient().complete(options);
  const body = response.choices[0]?.message.content?.trim();
  if (!body) throw new Error(`${model} returned an empty answer (finish reason: ${response.choices[0]?.finishReason ?? "none"})`);
  return body;
}

function capped(source: string): string {
  if (source.length <= MAX_SOURCE_CHARS) return source;
  const kept = source.slice(0, MAX_SOURCE_CHARS);
  return `${kept}\n[… source truncated here: ${source.length - MAX_SOURCE_CHARS} more characters not shown]`;
}
