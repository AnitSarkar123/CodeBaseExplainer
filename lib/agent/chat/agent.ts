import {
  getAiClient,
  parseFallbackToolCall,
  type AiClient,
  type AiConfig,
  type ChatMessage,
  type ToolDefinition,
} from "../../ai/client.ts";
import { getActiveProvider, loadAiConfig } from "../../ai/config.ts";
import { callTool, TOOLS } from "../registry.ts";
import { ToolContext } from "../context.ts";
import type { Db } from "../context.ts";
import { UNTRUSTED_NOTICE } from "../result.ts";
import { SYSTEM_PROMPT, type AgentEvent, type AgentMessageMeta, type Citation } from "./types.ts";
import type { Json } from "../../supabase/database.types.ts";
import { recordEvidence, validateCitations, type Evidence } from "./citations.ts";
import { summarizeDropped, windowHistory } from "./context.ts";
import { loadHistory, type MessageRow } from "./store.ts";

// The agent loop. Investigation steps are non-streaming complete() calls with
// the registry's tools; the final answer is streamed to the caller. Bounded
// three ways: tool iterations, history tokens, and tool-result size.

export const MAX_STEPS = 12;
const TOOL_RESULT_CHAR_CAP = 6_000;
const HISTORY_TOKEN_SHARE = 0.6;

export type RunAgentOptions = {
  db: Db;
  analysisId: string;
  userMessage: string;
  history?: MessageRow[];
  client?: AiClient;
  config?: AiConfig;
  signal?: AbortSignal;
  maxSteps?: number;
  /** Optional system prompt override for a specialised caller (the tutor). */
  system?: string;
};

const PARAM_DESCRIPTIONS: Record<string, { type: "string" | "integer"; description: string }> = {
  path: { type: "string", description: "Repository-relative path" },
  pathPrefix: { type: "string", description: "Repository-relative directory or file prefix" },
  query: { type: "string", description: "Search term" },
  symbol: { type: "string", description: "Qualified symbol name" },
  qualifiedName: { type: "string", description: "Qualified symbol name" },
  name: { type: "string", description: "Symbol name" },
  from: { type: "string", description: "Qualified symbol name the path starts at" },
  to: { type: "string", description: "Qualified symbol name the path should reach" },
  startLine: { type: "integer", description: "1-based line number" },
  endLine: { type: "integer", description: "1-based line number" },
  maxLines: { type: "integer", description: "Maximum lines to return" },
  depth: { type: "integer", description: "Traversal depth, 1-5" },
  limit: { type: "integer", description: "Maximum rows, 1-200" },
  cursor: { type: "integer", description: "Page offset" },
  maxDepth: { type: "integer", description: "Traversal depth, 1-5" },
  maxEntries: { type: "integer", description: "Maximum tree entries, 10-200" },
  maxNodes: { type: "integer", description: "Maximum graph nodes" },
};

function toolDefinitions(): ToolDefinition[] {
  return TOOLS.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      // Each tool advertises only the arguments it accepts: a shared bag
      // invites the model to pass fields a strict validator will reject.
      parameters: {
        type: "object",
        properties: Object.fromEntries(
          tool.fields.map((field) => [field, PARAM_DESCRIPTIONS[field] ?? { type: "string" as const, description: field }]),
        ),
        required: [],
      },
    },
  }));
}

export async function* runAgent(options: RunAgentOptions): AsyncGenerator<AgentEvent, void, unknown> {
  const client = options.client ?? getAiClient();
  const config = options.config ?? loadAiConfig();
  const provider = getActiveProvider(config);
  const model = provider.agentModel;
  const budgetTokens = provider.contextWindowBudget * HISTORY_TOKEN_SHARE;
  const maxSteps = options.maxSteps ?? MAX_STEPS;
  const signal = options.signal ?? new AbortController().signal;
  const ctx = new ToolContext(options.db, options.analysisId);

  // 1. History: load if not handed in, trim to the budget, summarize the tail.
  const rows = options.history ?? await loadHistory(options.db, ctx.analysisId);
  const history: ChatMessage[] = rows.map((row) => ({ role: row.role as ChatMessage["role"], content: row.content }));
  const window = windowHistory(history, budgetTokens);
  const summary = summarizeDropped(window.dropped);
  const messages: ChatMessage[] = [
    { role: "system", content: options.system ?? SYSTEM_PROMPT },
    ...(summary !== "" ? [{ role: "system" as const, content: summary }] : []),
    ...window.kept,
    { role: "user", content: options.userMessage },
  ];

  const evidence: Evidence = new Map();
  const toolCache = new Map<string, string>();
  const toolsUsed = new Set<string>();
  const capabilities = client.getCapabilities(model);
  const supportsTools = capabilities.supportsToolCalling;
  const definitions = toolDefinitions();
  let steps = 0;
  let fellBack = false;
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };

  // 2. Investigate.
  let answer: string | null = null;
  while (steps < maxSteps && answer === null && !signal.aborted) {
    steps++;
    yield { type: "status", step: steps };
    const response = await client.complete({
      model,
      messages,
      ...(supportsTools ? { tools: definitions, toolChoice: "auto" as const } : {}),
      signal,
    });
    usage = {
      promptTokens: usage.promptTokens + response.usage.promptTokens,
      completionTokens: usage.completionTokens + response.usage.completionTokens,
      totalTokens: usage.totalTokens + response.usage.totalTokens,
      estimated: usage.estimated || (response.usage.estimated ?? false),
    };
    const choice = response.choices[0]?.message;

    // Native tool path.
    if (choice?.tool_calls && choice.tool_calls.length > 0) {
      messages.push({ role: "assistant", content: choice.content ?? "", tool_calls: choice.tool_calls });
      for (const call of choice.tool_calls) {
        yield { type: "status", step: steps, tool: call.function.name };
        let args: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON.parse(call.function.arguments || "{}");
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
        } catch {
          // Fall through: the tool layer rejects unknown/invalid args itself.
        }
        const cacheKey = `${call.function.name}|${JSON.stringify(args)}`;
        const cached = toolCache.get(cacheKey);
        if (cached !== undefined) {
          messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: cached });
          yield { type: "tool_result", tool: call.function.name, ok: true, cached: true };
          continue;
        }
        const result = await callTool(call.function.name, ctx, args, signal);
        toolsUsed.add(call.function.name);
        if (result.ok && "data" in result) recordToolEvidence(evidence, call.function.name, result.data);
        const content = JSON.stringify(result.ok ? { ok: true, data: result.data, truncated: result.truncated } : { ok: false, error: result.error });
        const stored = content.length > TOOL_RESULT_CHAR_CAP ? content.slice(0, TOOL_RESULT_CHAR_CAP) + "…[truncated]" : content;
        toolCache.set(cacheKey, stored);
        messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: stored });
        yield {
          type: "tool_result",
          tool: call.function.name,
          ok: result.ok,
          cached: false,
          detail: toolDetail(call.function.name, args),
          ...(result.ok ? {} : { error: result.error.message }),
        };
      }
      continue;
    }

    // Fallback orchestration: the provider cannot call tools, so it asks for a
    // JSON retrieval request instead. Same registry, same validation.
    if (!supportsTools) {
      fellBack = true;
      const requested = parseFallbackToolCall(choice?.content ?? "", definitions);
      if (requested) {
        yield { type: "status", step: steps, tool: requested.name };
        const cacheKey = `${requested.name}|${JSON.stringify(requested.arguments)}`;
        const cached = toolCache.get(cacheKey);
        if (cached === undefined) {
          const result = await callTool(requested.name, ctx, requested.arguments, signal);
          toolsUsed.add(requested.name);
          if (result.ok && "data" in result) recordToolEvidence(evidence, requested.name, result.data);
          const content = JSON.stringify(result.ok ? { ok: true, data: result.data, truncated: result.truncated } : { ok: false, error: result.error });
          const stored = content.length > TOOL_RESULT_CHAR_CAP ? content.slice(0, TOOL_RESULT_CHAR_CAP) + "…[truncated]" : content;
          toolCache.set(cacheKey, stored);
          messages.push({ role: "user", content: `Tool ${requested.name} returned: ${stored}\n\n${UNTRUSTED_NOTICE}\nCall the next tool as JSON, or answer with {"answer": "..."}.` });
        } else {
          messages.push({ role: "user", content: `Cached result for ${requested.name}: ${cached}\nCall the next tool as JSON, or answer with {"answer": "..."}.` });
        }
        yield { type: "tool_result", tool: requested.name, ok: cached !== undefined ? true : false, cached: cached !== undefined, detail: toolDetail(requested.name, requested.arguments) };
        continue;
      }
      // No tool request and no JSON answer: try to read a plain answer.
      const content = choice?.content ?? "";
      try {
        const parsed = JSON.parse(content) as { answer?: unknown };
        if (typeof parsed.answer === "string") {
          answer = parsed.answer;
          break;
        }
      } catch {
        // Not JSON — treat the content as the answer if it is non-empty.
      }
      if (content.trim() !== "") {
        answer = content;
        break;
      }
      messages.push({ role: "user", content: `Respond with JSON only: {"tool": "<name>", "arguments": {...}} to investigate, or {"answer": "..."} to answer.` });
      continue;
    }

    // Native path, no tool calls: this is the answer.
    answer = choice?.content ?? "";
  }

  if (answer === null) {
    if (signal.aborted) {
      yield { type: "error", message: "the request was cancelled" };
      return;
    }
    answer = "I couldn't finish investigating within the step budget, so I don't have a grounded answer. Try a narrower question.";
    yield { type: "status", step: steps };
  }

  // 3. Citations: keep what the run actually retrieved, drop and report the rest.
  const { repository, commitSha } = await ctx.analysis();
  const report = validateCitations(answer, evidence, commitSha);
  void repository;
  const labelled = /\[(source|inferred|hypothetical)\]/i.test(answer);

  // 4. Stream the answer out in chunks (see the spec note on provider streaming).
  for (const chunk of chunkText(answer)) {
    if (signal.aborted) {
      yield { type: "error", message: "the request was cancelled" };
      return;
    }
    yield { type: "answer", text: chunk };
  }
  yield {
    type: "citations",
    citations: report.kept,
    dropped: report.dropped,
    labelled,
  };
  yield { type: "done", usage, fellBack };
}

// One line of what the call targeted, for the activity pane. Not model
// reasoning — just the argument the agent chose.
function toolDetail(tool: string, args: Record<string, unknown>): string | undefined {
  const value = (key: string): string | undefined => (typeof args[key] === "string" ? (args[key] as string) : undefined);
  const path = value("path") ?? value("pathPrefix");
  const query = value("query") ?? value("symbol") ?? value("qualifiedName");
  const pair = value("from") && value("to") ? `${value("from")} → ${value("to")}` : undefined;
  if (path) return `${tool}: ${path}`;
  if (query) return `${tool}: ${query}`;
  if (pair) return pair;
  return undefined;
}

function recordToolEvidence(evidence: Evidence, tool: string, data: unknown): void {
  const record = (path: string | undefined, start: unknown, end: unknown): void => {
    if (typeof path === "string") {
      recordEvidence(evidence, path, typeof start === "number" ? start : null, typeof end === "number" ? end : null);
    }
  };
  if (typeof data !== "object" || data === null) return;
  const source = data as { path?: unknown; startLine?: unknown; endLine?: unknown; lines?: unknown; items?: unknown; results?: unknown; candidates?: unknown };
  record(source.path as string | undefined, source.startLine, source.endLine);
  if (Array.isArray(source.items)) {
    for (const item of source.items as Record<string, unknown>[]) {
      record(item.path as string | undefined, item.startLine, item.line);
    }
  }
  if (Array.isArray(source.results)) {
    for (const item of source.results as Record<string, unknown>[]) {
      record(item.path as string | undefined, item.start_line, item.end_line);
    }
  }
  if (Array.isArray(source.candidates)) {
    for (const item of source.candidates as Record<string, unknown>[]) {
      record(item.path as string | undefined, item.startLine, item.endLine);
    }
  }
  void tool;
}

// Word-bounded chunks so SSE frames don't split tokens mid-word.
export function chunkText(text: string, size = 24): string[] {
  const words = text.split(/(\s+)/);
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    current += word;
    if (current.length >= size && word.trim() !== "") {
      chunks.push(current);
      current = "";
    }
  }
  if (current !== "") chunks.push(current);
  return chunks.length > 0 ? chunks : [text];
}

export type AgentRunResult = { answer: string; meta: AgentMessageMeta; usage: { totalTokens: number; promptTokens: number; completionTokens: number; estimated: boolean } };

// Collect a full run without streaming — for tests and for the non-streaming
// API path that persists the exchange.
export async function runAgentToCompletion(options: RunAgentOptions): Promise<AgentRunResult> {
  let answer = "";
  let citations: Citation[] = [];
  const toolsUsed: string[] = [];
  let steps = 0;
  let fellBack = false;
  let usage: AgentRunResult["usage"] = { totalTokens: 0, promptTokens: 0, completionTokens: 0, estimated: false };
  for await (const event of runAgent(options)) {
    if (event.type === "answer") answer += event.text;
    else if (event.type === "citations") citations = event.citations;
    else if (event.type === "tool_result" && !event.cached) toolsUsed.push(event.tool);
    else if (event.type === "status") steps = event.step;
    else if (event.type === "done") {
      usage = event.usage;
      fellBack = event.fellBack;
    }
  }
  return { answer, meta: { citations: citations as unknown as Json, toolsUsed, steps, fellBack }, usage };
}

