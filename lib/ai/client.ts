/**
 * Provider-agnostic AI client.
 *
 * Everything provider-specific lives in `config.ts`; this module talks plain
 * OpenAI-compatible HTTP so the same code runs under the Next.js Node runtime
 * and a Supabase Edge Function's Deno runtime. Callers get rate limiting,
 * retries, cancellation, token accounting and schema validation for free.
 *
 * One place constructs the client, per the project rules.
 */

import type { AiConfig, ModelConfig, ProviderCapabilities, ProviderConfig } from "./config.ts";
import { getActiveProvider, getModelConfig, loadAiConfig, setAiConfig, validateAiConfig } from "./config.ts";
import { aiScope } from "./scope.ts";
import { readEnvTrimmed } from "./env.ts";

// ============================================================================
// Types
// ============================================================================

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface JsonSchema {
  name: string;
  strict: boolean;
  schema: Record<string, unknown>;
}

export type ResponseFormat = "text" | "json" | { type: "json_schema"; json_schema: JsonSchema };

export interface ChatCompletionOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: "low" | "medium" | "high";
  verbosity?: "low" | "medium" | "high";
  responseFormat?: ResponseFormat;
  tools?: ToolDefinition[];
  toolChoice?: "auto" | "none" | { type: "function"; function: { name: string } };
  signal?: AbortSignal;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  /** True when the provider reported no usage and these numbers are estimated. */
  estimated?: boolean;
}

export interface ChatCompletionResponse {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    message: ChatMessage;
    finishReason: string;
  }>;
  usage: TokenUsage;
  /** Non-fatal degradations the client applied, e.g. schema sent as text. */
  fallbacks: string[];
}

export interface StreamChunk {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    delta: Partial<ChatMessage>;
    finishReason: string | null;
  }>;
  usage?: TokenUsage;
  fallbacks?: string[];
}

export interface RateLimitState {
  requestsThisMinute: number;
  tokensThisMinute: number;
  tokensToday: number;
  lastMinuteReset: number;
  lastDayReset: number;
  /** In-flight requests and requests waiting for a slot. */
  inFlight: number;
  queued: number;
  dailyQuota: number;
}

export interface ModelMetrics {
  requests: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface AiMetrics {
  requests: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  byModel: Record<string, ModelMetrics>;
  /** Window start for the daily counters (UTC midnight). */
  dayStartedAt: number;
}

export interface AiClient {
  /** Send a chat completion request. */
  complete(options: ChatCompletionOptions): Promise<ChatCompletionResponse>;
  /** Stream a chat completion. */
  stream(options: ChatCompletionOptions): AsyncGenerator<StreamChunk, void, unknown>;
  /** Current rate-limit and concurrency state. */
  getRateLimitState(): RateLimitState;
  /** Today's consumption, total and per model. */
  getTokenStats(): { totalToday: number; byModel: Record<string, number> };
  /** Full counters, including failures and reasoning tokens. */
  getMetrics(): AiMetrics;
  /** Capabilities for a model id under the active provider. */
  getCapabilities(model: string): ProviderCapabilities;
  /** The active provider's configuration. */
  getProvider(): ProviderConfig;
  /** Zero today's counters without changing the window. */
  resetDailyCounters(): void;
}

// ============================================================================
// Errors
// ============================================================================

/** An HTTP-level failure from the provider. */
export class AiRequestError extends Error {
  readonly status: number;
  readonly body: string;
  /** Server-requested wait before retrying, in ms. */
  readonly retryAfterMs: number | undefined;

  constructor(message: string, status: number, body: string, retryAfterMs?: number) {
    super(message);
    this.name = "AiRequestError";
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

/** The provider cannot do what the caller asked, and no fallback applies. */
export class AiUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiUnsupportedError";
  }
}

/** A response body did not match the schema it was asked to follow. */
export class AiSchemaError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[]) {
    super(message);
    this.name = "AiSchemaError";
    this.issues = issues;
  }
}

// ============================================================================
// Tracing (LangSmith) — optional, off unless configured
// ============================================================================

export type TracingStatus = { on: true; project: string } | { on: false; reason: string };

export function tracingStatus(): TracingStatus {
  if (readEnvTrimmed("LANGSMITH_TRACING")?.toLowerCase() !== "true") {
    return { on: false, reason: 'LANGSMITH_TRACING isn\'t "true"' };
  }
  if (!readEnvTrimmed("LANGSMITH_API_KEY")) return { on: false, reason: "LANGSMITH_API_KEY isn't set" };
  return { on: true, project: readEnvTrimmed("LANGSMITH_PROJECT") ?? "cartograph" };
}

export function traceConfig(name: string) {
  return { name, run_type: "chain", tracingEnabled: tracingStatus().on } as const;
}

// ============================================================================
// Utilities
// ============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomId(): string {
  const maybeRandomUuid = Reflect.get(globalThis, "crypto") as { randomUUID?: () => string } | undefined;
  if (typeof maybeRandomUuid?.randomUUID === "function") return maybeRandomUuid.randomUUID();
  // Deno and Node both expose crypto.randomUUID; this is only a guard for an
  // exotic runtime where it isn't, so ids stay unique enough for logs.
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Rough token estimate used for rate limiting before a request exists. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ============================================================================
// Token bucket
// ============================================================================

class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(capacity: number, refillPerMinute: number) {
    this.capacity = Math.max(1, capacity);
    this.tokens = this.capacity;
    this.lastRefill = Date.now();
    this.refillPerMs = Math.max(1, refillPerMinute) / 60_000;
  }

  async take(count: number): Promise<void> {
    // A single request bigger than the whole bucket would wait forever, so it
    // waits for a full bucket instead. The provider is the real limiter there.
    const wanted = Math.min(Math.max(1, count), this.capacity);
    while (true) {
      this.refill();
      if (this.tokens >= wanted) {
        this.tokens -= wanted;
        return;
      }
      const waitMs = Math.ceil((wanted - this.tokens) / this.refillPerMs);
      await sleep(Math.min(Math.max(waitMs, 10), 1_000));
    }
  }

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.lastRefill) * this.refillPerMs);
    this.lastRefill = now;
  }

  /** Consumed within the current window (approximate, refills continuously). */
  consumed(): number {
    this.refill();
    return Math.round(this.capacity - this.tokens);
  }
}

// ============================================================================
// Concurrency limiter
// ============================================================================

/**
 * Hand-off semaphore. `acquire` resolves with a release function; slots are
 * transferred directly to the next waiter so `active` never overstates load.
 * Unlike a promise queue it works for async generators, which can't be passed
 * to `enqueue(() => Promise<T>)`.
 */
class Semaphore {
  private available: number;
  private readonly waiters: Array<() => void> = [];
  private active = 0;

  constructor(max: number) {
    this.available = Math.max(1, max);
  }

  async acquire(): Promise<() => void> {
    if (this.available > 0) {
      this.available--;
      this.active++;
      return this.makeRelease();
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.active++;
    return this.makeRelease();
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
      else this.available++;
    };
  }

  get state(): { active: number; queued: number } {
    return { active: this.active, queued: this.waiters.length };
  }
}

// ============================================================================
// Token accounting
// ============================================================================

function utcDayStart(at: number): number {
  const date = new Date(at);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Daily counters keyed to the UTC calendar day, plus failure tracking. */
class TokenAccountant {
  private metrics: AiMetrics;

  constructor() {
    this.metrics = this.empty();
  }

  private empty(): AiMetrics {
    return {
      requests: 0,
      failures: 0,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      byModel: {},
      dayStartedAt: utcDayStart(Date.now()),
    };
  }

  private modelEntry(model: string): ModelMetrics {
    const existing = this.metrics.byModel[model];
    if (existing) return existing;
    const created: ModelMetrics = {
      requests: 0,
      failures: 0,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    };
    this.metrics.byModel[model] = created;
    return created;
  }

  recordRequest(model: string): void {
    this.roll();
    this.metrics.requests++;
    this.modelEntry(model).requests++;
  }

  recordFailure(model: string): void {
    this.roll();
    this.metrics.failures++;
    this.modelEntry(model).failures++;
  }

  recordUsage(usage: TokenUsage, model: string): void {
    this.roll();
    const entry = this.modelEntry(model);
    const reasoning = usage.reasoningTokens ?? 0;

    this.metrics.promptTokens += usage.promptTokens;
    this.metrics.completionTokens += usage.completionTokens;
    this.metrics.totalTokens += usage.totalTokens;
    this.metrics.reasoningTokens += reasoning;

    entry.promptTokens += usage.promptTokens;
    entry.completionTokens += usage.completionTokens;
    entry.totalTokens += usage.totalTokens;
    entry.reasoningTokens += reasoning;
  }

  snapshot(): AiMetrics {
    this.roll();
    const byModel: Record<string, ModelMetrics> = {};
    for (const [key, value] of Object.entries(this.metrics.byModel)) byModel[key] = { ...value };
    return { ...this.metrics, byModel };
  }

  total(): number {
    this.roll();
    return this.metrics.totalTokens;
  }

  reset(): void {
    this.metrics = this.empty();
  }

  /** Counters are per UTC day, not a rolling window, so "daily" matches a quota. */
  private roll(): void {
    const dayStart = utcDayStart(Date.now());
    if (dayStart !== this.metrics.dayStartedAt) this.metrics = this.empty();
  }
}

// ============================================================================
// Retry with exponential backoff
// ============================================================================

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  signal?: AbortSignal;
}

const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
};

export async function withRetry<T>(fn: () => Promise<T>, options: Partial<RetryOptions> = {}): Promise<T> {
  const opts = { ...DEFAULT_RETRY_OPTIONS, ...options };

  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (opts.signal?.aborted) throw error;

      const retryable =
        error instanceof AiRequestError
          ? RETRYABLE_STATUSES.has(error.status) || error.retryAfterMs !== undefined
          : false;

      if (!retryable || attempt >= opts.maxRetries) throw error;

      const backoff = Math.min(opts.baseDelayMs * 2 ** attempt, opts.maxDelayMs);
      const jittered = backoff / 2 + Math.random() * (backoff / 2);
      const requested = error instanceof AiRequestError ? error.retryAfterMs : undefined;
      await sleep(requested ?? jittered);
    }
  }
}

// ============================================================================
// Request construction
// ============================================================================

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number.parseFloat(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1_000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

/** Turns a JSON Schema into an instruction for providers that can't enforce one. */
function schemaInstruction(jsonSchema: JsonSchema): string {
  return [
    `Reply with a single JSON object and nothing else. It must satisfy this JSON Schema named "${jsonSchema.name}":`,
    JSON.stringify(jsonSchema.schema),
  ].join("\n");
}

function toolInstruction(tools: ToolDefinition[]): string {
  const signatures = tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }));
  return [
    "Tools are available but this endpoint has no native tool calling. To call one, reply with a single JSON object and nothing else:",
    '{"tool": "<name>", "arguments": { ... }}',
    "Otherwise reply in plain text as usual.",
    `Available tools: ${JSON.stringify(signatures)}`,
  ].join("\n");
}

interface PreparedBody {
  body: Record<string, unknown>;
  messages: ChatMessage[];
  fallbacks: string[];
}

/**
 * Builds the request payload for a model. Degradations are recorded rather than
 * assumed: a caller can see when a schema became a prompt instruction.
 */
function prepareBody(
  provider: ProviderConfig,
  modelConfig: ModelConfig,
  options: ChatCompletionOptions,
  stream: boolean,
): PreparedBody {
  const capabilities = modelConfig.capabilities;
  const fallbacks: string[] = [];
  const messages = options.messages.map((message) => ({ ...message }));

  const body: Record<string, unknown> = {
    model: options.model,
    messages,
    temperature: options.temperature ?? 0.1,
    max_tokens: options.maxTokens ?? Math.min(provider.maxOutputTokens, capabilities.defaultMaxOutputTokens),
    stream,
  };

  if (capabilities.supportsReasoningEffort) {
    const effort = options.reasoningEffort ?? modelConfig.defaultReasoningEffort;
    if (effort) body.reasoning_effort = effort;
  } else if (options.reasoningEffort) {
    fallbacks.push(`reasoning_effort "${options.reasoningEffort}" not sent: unsupported by ${options.model}`);
  }

  if (capabilities.supportsVerbosity) {
    const verbosity = options.verbosity ?? modelConfig.defaultVerbosity;
    if (verbosity) body.verbosity = verbosity;
  } else if (options.verbosity) {
    fallbacks.push(`verbosity "${options.verbosity}" not sent: unsupported by ${options.model}`);
  }

  const responseFormat = options.responseFormat;
  if (responseFormat && responseFormat !== "text") {
    if (typeof responseFormat === "object") {
      if (capabilities.supportsJsonSchema) {
        body.response_format = responseFormat;
      } else {
        body.response_format = { type: "json_object" };
        messages.push({ role: "system", content: schemaInstruction(responseFormat.json_schema) });
        fallbacks.push("json_schema sent as json_object plus a schema instruction");
      }
    } else {
      body.response_format = { type: "json_object" };
    }
  }

  if (options.tools && options.tools.length > 0) {
    if (capabilities.supportsToolCalling) {
      body.tools = options.tools;
      if (options.toolChoice) body.tool_choice = options.toolChoice;
    } else {
      messages.push({ role: "system", content: toolInstruction(options.tools) });
      fallbacks.push("native tool calling unavailable: tools described in the system prompt");
    }
  }

  if (stream && capabilities.supportsStreamUsage) {
    // Without this most providers omit usage on the final chunk.
    body.stream_options = { include_usage: true };
  }

  return { body, messages, fallbacks };
}

/** Tool call emitted as JSON by a provider without native tool calling. */
export interface FallbackToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export function parseFallbackToolCall(content: string, tools: ToolDefinition[]): FallbackToolCall | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(content));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const tool = Reflect.get(parsed, "tool");
  const args = Reflect.get(parsed, "arguments");
  if (typeof tool !== "string" || !tools.some((entry) => entry.function.name === tool)) return null;
  if (typeof args !== "object" || args === null) return null;

  return { name: tool, arguments: args as Record<string, unknown> };
}

// ============================================================================
// Response parsing
// ============================================================================

function mapFinishReason(reason: string | null | undefined): string {
  return reason ?? "stop";
}

function parseUsage(raw: unknown, estimate?: TokenUsage): TokenUsage {
  if (typeof raw !== "object" || raw === null) {
    if (estimate) return { ...estimate, estimated: true };
    return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: true };
  }
  const promptTokens = Number(Reflect.get(raw, "prompt_tokens") ?? 0);
  const completionTokens = Number(Reflect.get(raw, "completion_tokens") ?? 0);
  const details = Reflect.get(raw, "completion_tokens_details");
  const reasoning =
    typeof details === "object" && details !== null
      ? Reflect.get(details, "reasoning_tokens")
      : Reflect.get(raw, "reasoning_tokens");
  const totalTokens = Number(Reflect.get(raw, "total_tokens") ?? promptTokens + completionTokens);

  const usage: TokenUsage = {
    promptTokens: Number.isFinite(promptTokens) ? promptTokens : 0,
    completionTokens: Number.isFinite(completionTokens) ? completionTokens : 0,
    totalTokens: Number.isFinite(totalTokens) ? totalTokens : 0,
  };
  if (typeof reasoning === "number" && Number.isFinite(reasoning)) usage.reasoningTokens = reasoning;
  return usage;
}

function parseMessage(raw: unknown): ChatMessage {
  if (typeof raw !== "object" || raw === null) return { role: "assistant", content: "" };
  const role = Reflect.get(raw, "role");
  const content = Reflect.get(raw, "content");
  const toolCalls = Reflect.get(raw, "tool_calls");

  const message: ChatMessage = {
    role: role === "system" || role === "user" || role === "assistant" || role === "tool" ? role : "assistant",
    content: typeof content === "string" ? content : "",
  };
  if (Array.isArray(toolCalls)) message.tool_calls = toolCalls as ToolCall[];
  return message;
}

function requestCost(options: ChatCompletionOptions, maxTokens: number): number {
  const prompt = options.messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  const output = options.maxTokens ?? maxTokens;
  return prompt + output;
}

// ============================================================================
// Client factory
// ============================================================================

function createAiClient(config: AiConfig): AiClient {
  const provider = getActiveProvider(config);
  const accountant = new TokenAccountant();
  const requestBucket = new TokenBucket(provider.requestsPerMinute, provider.requestsPerMinute);
  const tokenBucket = new TokenBucket(provider.tokensPerMinute, provider.tokensPerMinute);
  const semaphore = new Semaphore(provider.maxConcurrentRequests);

  const assertQuotaAvailable = (): void => {
    if (provider.dailyTokenQuota > 0 && accountant.total() >= provider.dailyTokenQuota) {
      throw new AiRequestError(
        `Daily token quota reached for ${provider.key}: ${accountant.total()} of ${provider.dailyTokenQuota} tokens`,
        429,
        "",
      );
    }
  };

  const post = async (body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<Response> => {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    // Streaming responses stay open longer than a completion, but the timeout
    // still bounds a request that never produces bytes.
    const timeoutId = setTimeout(() => controller.abort(new Error("AI request timed out")), provider.requestTimeoutMs);

    try {
      const response = await fetch(`${provider.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${provider.apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": "cartograph/1.0",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new AiRequestError(
          `AI request failed (${response.status}) from ${provider.key}: ${text.slice(0, 500)}`,
          response.status,
          text,
          parseRetryAfter(response.headers.get("retry-after")),
        );
      }

      return response;
    } finally {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  };

  const complete = async (options: ChatCompletionOptions): Promise<ChatCompletionResponse> => {
    const modelConfig = getModelConfig(config, options.model);
    assertQuotaAvailable();

    const prepared = prepareBody(provider, modelConfig, options, false);
    const cost = requestCost(options, modelConfig.capabilities.defaultMaxOutputTokens);

    await requestBucket.take(1);
    await tokenBucket.take(cost);
    const release = await semaphore.acquire();
    accountant.recordRequest(options.model);

    try {
      return await withRetry(
        async () => {
          const response = await post(prepared.body, options.signal);
          const payload: unknown = await response.json();
          if (typeof payload !== "object" || payload === null) {
            throw new AiRequestError("AI response was not a JSON object", 502, "");
          }

          const rawChoices = Reflect.get(payload, "choices");
          const choices = Array.isArray(rawChoices) ? rawChoices : [];
          if (choices.length === 0) {
            throw new AiRequestError("AI response contained no choices", 502, JSON.stringify(payload).slice(0, 500));
          }

          const usage = parseUsage(Reflect.get(payload, "usage"), {
            promptTokens: estimateTokens(prepared.messages.map((m) => m.content).join("\n")),
            completionTokens: 0,
            totalTokens: 0,
          });
          accountant.recordUsage(usage, options.model);

          return {
            id: typeof Reflect.get(payload, "id") === "string" ? (Reflect.get(payload, "id") as string) : randomId(),
            model:
              typeof Reflect.get(payload, "model") === "string" ? (Reflect.get(payload, "model") as string) : options.model,
            choices: choices.map((choice, index) => ({
              index,
              message: parseMessage(Reflect.get(choice, "message")),
              finishReason: mapFinishReason(Reflect.get(choice, "finish_reason") as string | null | undefined),
            })),
            usage,
            fallbacks: prepared.fallbacks,
          };
        },
        { signal: options.signal },
      );
    } catch (error) {
      accountant.recordFailure(options.model);
      throw error;
    } finally {
      release();
    }
  };

  const stream = async function* (options: ChatCompletionOptions): AsyncGenerator<StreamChunk, void, unknown> {
    const modelConfig = getModelConfig(config, options.model);
    assertQuotaAvailable();

    const prepared = prepareBody(provider, modelConfig, options, true);
    const cost = requestCost(options, modelConfig.capabilities.defaultMaxOutputTokens);

    await requestBucket.take(1);
    await tokenBucket.take(cost);
    const release = await semaphore.acquire();
    accountant.recordRequest(options.model);

    let recorded = false;
    try {
      const response = await withRetry(() => post(prepared.body, options.signal), { signal: options.signal });
      if (!response.body) throw new AiRequestError("AI streaming response had no body", 502, "");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (data === "[DONE]") return;
            if (data.length === 0) continue;

            let payload: unknown;
            try {
              payload = JSON.parse(data);
            } catch {
              // A malformed frame is dropped rather than aborting the stream;
              // the final usage frame is what matters for accounting.
              continue;
            }
            if (typeof payload !== "object" || payload === null) continue;

            const rawChoices = Reflect.get(payload, "choices");
            const choices = Array.isArray(rawChoices) ? rawChoices : [];
            const usageRaw = Reflect.get(payload, "usage");
            const usage = usageRaw === null || usageRaw === undefined ? undefined : parseUsage(usageRaw);

            if (usage) {
              accountant.recordUsage(usage, options.model);
              recorded = true;
            }

            const chunk: StreamChunk = {
              id: typeof Reflect.get(payload, "id") === "string" ? (Reflect.get(payload, "id") as string) : randomId(),
              model:
                typeof Reflect.get(payload, "model") === "string"
                  ? (Reflect.get(payload, "model") as string)
                  : options.model,
              choices: choices.map((choice, index) => {
                const delta = Reflect.get(choice, "delta");
                const finishReason = Reflect.get(choice, "finish_reason");
                const parsedDelta: Partial<ChatMessage> = {};
                if (typeof delta === "object" && delta !== null) {
                  const role = Reflect.get(delta, "role");
                  const content = Reflect.get(delta, "content");
                  const toolCalls = Reflect.get(delta, "tool_calls");
                  if (typeof role === "string") parsedDelta.role = role as ChatMessage["role"];
                  if (typeof content === "string") parsedDelta.content = content;
                  if (Array.isArray(toolCalls)) parsedDelta.tool_calls = toolCalls as ToolCall[];
                }
                return {
                  index,
                  delta: parsedDelta,
                  finishReason: typeof finishReason === "string" ? mapFinishReason(finishReason) : null,
                };
              }),
            };
            if (prepared.fallbacks.length > 0) chunk.fallbacks = prepared.fallbacks;
            yield chunk;
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!recorded) {
        // The provider never reported usage; record an estimate so the quota
        // check isn't silently blind to streamed traffic.
        accountant.recordUsage(
          {
            promptTokens: estimateTokens(options.messages.map((m) => m.content).join("\n")),
            completionTokens: 0,
            totalTokens: 0,
            estimated: true,
          },
          options.model,
        );
      }
    } catch (error) {
      accountant.recordFailure(options.model);
      throw error;
    } finally {
      release();
    }
  };

  return {
    complete,
    stream,
    getRateLimitState: () => {
      const concurrency = semaphore.state;
      return {
        requestsThisMinute: requestBucket.consumed(),
        tokensThisMinute: tokenBucket.consumed(),
        tokensToday: accountant.total(),
        lastMinuteReset: Date.now(),
        lastDayReset: accountant.snapshot().dayStartedAt,
        inFlight: concurrency.active,
        queued: concurrency.queued,
        dailyQuota: provider.dailyTokenQuota,
      };
    },
    getTokenStats: () => {
      const metrics = accountant.snapshot();
      const byModel: Record<string, number> = {};
      for (const [model, entry] of Object.entries(metrics.byModel)) byModel[model] = entry.totalTokens;
      return { totalToday: metrics.totalTokens, byModel };
    },
    getMetrics: () => accountant.snapshot(),
    getCapabilities: (model: string) => getModelConfig(config, model).capabilities,
    getProvider: () => provider,
    resetDailyCounters: () => accountant.reset(),
  };
}

// ============================================================================
// Singleton
// ============================================================================

let clientInstance: AiClient | null = null;

/** Get or create the AI client. The only place a client is constructed. */
export function getAiClient(config?: AiConfig): AiClient {
  // A per-request scope (BYOK) outranks the process-wide singleton.
  const scope = aiScope.getStore();
  if (scope) {
    if (!scope.client) {
      const scoped = config ?? scope.config;
      validateAiConfig(scoped);
      scope.client = createAiClient(scoped);
    }
    return scope.client;
  }
  if (clientInstance) return clientInstance;
  const resolved = config ?? loadAiConfig();
  validateAiConfig(resolved);
  setAiConfig(resolved);
  clientInstance = createAiClient(resolved);
  return clientInstance;
}

/** Drop the singleton so the next call re-reads configuration (tests, config change). */
export function resetAiClient(): void {
  clientInstance = null;
  setAiConfig(null);
}

// ============================================================================
// Structured output validation
// ============================================================================

export interface ValidationResult<T> {
  success: boolean;
  data?: T;
  issues?: string[];
  error?: string;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural check against the JSON Schema subset providers actually use. */
function validateAgainstSchema(value: unknown, schema: JsonRecord, path: string, issues: string[]): void {
  const nullable = Reflect.get(schema, "nullable") === true;
  if (value === null) {
    if (!nullable && Reflect.get(schema, "type") !== "null") issues.push(`${path}: null is not allowed`);
    return;
  }

  const enumValues = Reflect.get(schema, "enum");
  if (Array.isArray(enumValues) && !enumValues.some((entry) => entry === value)) {
    issues.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(enumValues)}`);
  }

  const constant = Reflect.get(schema, "const");
  if (constant !== undefined && constant !== value) {
    issues.push(`${path}: expected ${JSON.stringify(constant)}`);
  }

  const anyOf = Reflect.get(schema, "anyOf");
  if (Array.isArray(anyOf)) {
    const matched = anyOf.some((branch) => {
      const branchIssues: string[] = [];
      validateAgainstSchema(value, branch as JsonRecord, path, branchIssues);
      return branchIssues.length === 0;
    });
    if (!matched) issues.push(`${path}: matched none of the anyOf branches`);
  }

  const oneOf = Reflect.get(schema, "oneOf");
  if (Array.isArray(oneOf)) {
    const matches = oneOf.filter((branch) => {
      const branchIssues: string[] = [];
      validateAgainstSchema(value, branch as JsonRecord, path, branchIssues);
      return branchIssues.length === 0;
    }).length;
    if (matches !== 1) issues.push(`${path}: matched ${matches} oneOf branches, expected exactly 1`);
  }

  const type = Reflect.get(schema, "type");
  const expected = Array.isArray(type) ? (type as string[]) : typeof type === "string" ? [type] : [];

  for (const kind of expected) {
    if (kind === "object" && !isRecord(value)) issues.push(`${path}: expected object`);
    if (kind === "array" && !Array.isArray(value)) issues.push(`${path}: expected array`);
    if (kind === "string" && typeof value !== "string") issues.push(`${path}: expected string`);
    if (kind === "number" && (typeof value !== "number" || !Number.isFinite(value))) issues.push(`${path}: expected number`);
    if (kind === "integer" && (typeof value !== "number" || !Number.isInteger(value))) issues.push(`${path}: expected integer`);
    if (kind === "boolean" && typeof value !== "boolean") issues.push(`${path}: expected boolean`);
    if (kind === "null" && value !== null) issues.push(`${path}: expected null`);
  }

  if (typeof value === "string") {
    const minLength = Reflect.get(schema, "minLength");
    const maxLength = Reflect.get(schema, "maxLength");
    const pattern = Reflect.get(schema, "pattern");
    if (typeof minLength === "number" && value.length < minLength) issues.push(`${path}: shorter than ${minLength}`);
    if (typeof maxLength === "number" && value.length > maxLength) issues.push(`${path}: longer than ${maxLength}`);
    if (typeof pattern === "string") {
      try {
        if (!new RegExp(pattern).test(value)) issues.push(`${path}: does not match ${pattern}`);
      } catch {
        issues.push(`${path}: schema pattern ${pattern} is not a valid regular expression`);
      }
    }
  }

  if (typeof value === "number") {
    const minimum = Reflect.get(schema, "minimum");
    const maximum = Reflect.get(schema, "maximum");
    if (typeof minimum === "number" && value < minimum) issues.push(`${path}: below minimum ${minimum}`);
    if (typeof maximum === "number" && value > maximum) issues.push(`${path}: above maximum ${maximum}`);
  }

  if (Array.isArray(value)) {
    const minItems = Reflect.get(schema, "minItems");
    const maxItems = Reflect.get(schema, "maxItems");
    if (typeof minItems === "number" && value.length < minItems) issues.push(`${path}: fewer than ${minItems} items`);
    if (typeof maxItems === "number" && value.length > maxItems) issues.push(`${path}: more than ${maxItems} items`);
    const itemSchema = Reflect.get(schema, "items");
    if (isRecord(itemSchema)) {
      value.forEach((item, index) => validateAgainstSchema(item, itemSchema, `${path}[${index}]`, issues));
    }
  }

  if (isRecord(value)) {
    const properties = Reflect.get(schema, "properties");
    const required = Reflect.get(schema, "required");
    const propMap = isRecord(properties) ? properties : {};

    if (Array.isArray(required)) {
      for (const key of required) {
        if (typeof key === "string" && !(key in value)) issues.push(`${path}: missing required "${key}"`);
      }
    }

    for (const [key, propertySchema] of Object.entries(propMap)) {
      if (!(key in value)) continue;
      if (isRecord(propertySchema)) {
        validateAgainstSchema(value[key], propertySchema, `${path}.${key}`, issues);
      }
    }

    const additional = Reflect.get(schema, "additionalProperties");
    if (additional === false) {
      for (const key of Object.keys(value)) {
        if (!(key in propMap)) issues.push(`${path}: unexpected property "${key}"`);
      }
    } else if (isRecord(additional)) {
      for (const key of Object.keys(value)) {
        if (key in propMap) continue;
        validateAgainstSchema(value[key], additional, `${path}.${key}`, issues);
      }
    }
  }
}

/** Parse `content` and check it against a JSON Schema. */
export function validateJsonOutput<T>(content: string, schema: JsonRecord): ValidationResult<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(content));
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }

  const issues: string[] = [];
  validateAgainstSchema(parsed, schema, "$", issues);
  if (issues.length > 0) return { success: false, issues };

  return { success: true, data: parsed as T, issues: [] };
}

/** Parse and validate, throwing instead of returning a result. */
export function parseJsonOutput<T>(content: string, schema: JsonRecord): T {
  const result = validateJsonOutput<T>(content, schema);
  if (!result.success) {
    throw new AiSchemaError(
      result.error ? `Model output was not JSON: ${result.error}` : `Model output did not match the schema`,
      result.issues ?? [],
    );
  }
  return result.data as T;
}

/**
 * Pull JSON out of a reply that may wrap it in prose or a fenced block. Fenced
 * content wins; otherwise the first balanced object or array is returned. Text
 * with no JSON returns the trimmed input so `JSON.parse` reports the real error.
 */
export function extractJson(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length === 0) return trimmed;

  const fenced = trimmed.match(/```(?:json|jsonc)?\s*([\s\S]*?)```/);
  if (fenced && fenced[1].trim().length > 0) return fenced[1].trim();

  const unfenced = trimmed.match(/```(?:json|jsonc)?\s*([\s\S]*)$/);
  if (unfenced && unfenced[1].trim().length > 0) return unfenced[1].trim();

  const firstBrace = trimmed.search(/[{[]/);
  if (firstBrace >= 0) {
    const slice = trimmed.slice(firstBrace);
    const balanced = takeBalancedJson(slice);
    if (balanced) return balanced;
  }

  return trimmed;
}

function takeBalancedJson(text: string): string | null {
  const open = text[0];
  const close = open === "{" ? "}" : open === "[" ? "]" : null;
  if (!close) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === open) depth++;
    else if (char === close) {
      depth--;
      if (depth === 0) return text.slice(0, index + 1);
    }
  }
  return null;
}

// ============================================================================
// Re-exports
// ============================================================================

export { getActiveProvider, getModelConfig, loadAiConfig, setAiConfig, validateAiConfig } from "./config.ts";
export { getAiConfig } from "./config.ts";
export type { AiConfig, ProviderConfig, ModelConfig, ProviderCapabilities } from "./config.ts";
