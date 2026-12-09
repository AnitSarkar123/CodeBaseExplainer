/**
 * Tests for the provider-independent AI layer.
 *
 * Run with `pnpm test`. The client is exercised through a stubbed `fetch`, so
 * no network, no key and no provider are needed: what's asserted is the shape
 * of the request we build, the fallbacks we report, and the accounting.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  AiRequestError,
  estimateTokens,
  extractJson,
  getAiClient,
  loadAiConfig,
  parseFallbackToolCall,
  resetAiClient,
  traceConfig,
  tracingStatus,
  validateJsonOutput,
  withRetry,
  type ResponseFormat,
  type ToolDefinition,
} from "./client.ts";

// ---------------------------------------------------------------------------
// fetch stub
// ---------------------------------------------------------------------------

interface CapturedRequest {
  url: string;
  body: {
    model: string;
    messages: Array<{ role: string; content: string }>;
    stream?: boolean;
    max_tokens?: number;
    response_format?: { type: string };
    tools?: unknown[];
    stream_options?: { include_usage?: boolean };
  };
}

const realFetch = globalThis.fetch;
let captured: CapturedRequest[] = [];

function stubFetch(handler: (request: CapturedRequest, init: RequestInit) => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: CapturedRequest = {
      url: String(input),
      body: JSON.parse(String(init?.body ?? "{}")),
    };
    captured.push(request);
    return handler(request, init ?? {});
  }) as typeof fetch;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completion(content: string, usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }): Response {
  return jsonResponse({
    id: "cmpl_test",
    model: "deepseek-v4",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage,
  });
}

function sseBody(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const TEST_ENV: Record<string, string> = {
  AI_PROVIDER: "deepseek",
  AI_DEEPSEEK_API_KEY: "test-key",
  // Limits that never make a test wait.
  AI_DEEPSEEK_REQUESTS_PER_MINUTE: "60000",
  AI_DEEPSEEK_TOKENS_PER_MINUTE: "1000000000",
  AI_DEEPSEEK_MAX_CONCURRENT_REQUESTS: "4",
  AI_DEEPSEEK_DAILY_TOKEN_QUOTA: "0",
  AI_DEEPSEEK_REQUEST_TIMEOUT_MS: "5000",
  AI_DEEPSEEK_MAX_OUTPUT_TOKENS: "1024",
};

function applyEnv(overrides: Record<string, string> = {}): void {
  for (const [key, value] of Object.entries({ ...TEST_ENV, ...overrides })) process.env[key] = value;
  resetAiClient();
  captured = [];
}

/** True when `error` is a fetch-style abort, which the client must not retry. */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "AbortErrorError");
}

beforeEach(() => {
  applyEnv();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetAiClient();
  for (const key of Object.keys(TEST_ENV)) delete process.env[key];
});

// ---------------------------------------------------------------------------
// extractJson
// ---------------------------------------------------------------------------

describe("extractJson", () => {
  it("prefers a fenced block over surrounding prose", () => {
    const content = 'Sure.\n```json\n{"role": "api"}\n```\nHope that helps.';
    assert.equal(extractJson(content), '{"role": "api"}');
  });

  it("takes the first balanced object out of prose", () => {
    const content = 'The answer is {"role": "ui", "confidence": 0.9} because reasons.';
    assert.equal(extractJson(content), '{"role": "ui", "confidence": 0.9}');
  });

  it("does not stop at a brace inside a string", () => {
    const content = '{"note": "a } brace", "role": "api"}';
    assert.equal(extractJson(content), content);
  });

  it("handles an unbalanced reply without throwing", () => {
    assert.equal(extractJson('{"role": "api"'), '{"role": "api"');
  });

  it("returns empty input unchanged", () => {
    assert.equal(extractJson("   "), "");
  });
});

// ---------------------------------------------------------------------------
// validateJsonOutput
// ---------------------------------------------------------------------------

const ROLE_SCHEMA = {
  type: "object",
  properties: {
    role: { type: "string", enum: ["ui", "api", "data", "tooling", "test", "docs", "config", "other"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["role"],
  additionalProperties: false,
};

describe("validateJsonOutput", () => {
  it("accepts output that satisfies the schema", () => {
    const result = validateJsonOutput<{ role: string }>('{"role": "api", "confidence": 0.8}', ROLE_SCHEMA);
    assert.equal(result.success, true);
    assert.equal(result.data?.role, "api");
  });

  it("rejects a value outside the enum", () => {
    const result = validateJsonOutput('{"role": "frontend"}', ROLE_SCHEMA);
    assert.equal(result.success, false);
    assert.ok(result.issues?.some((issue) => issue.includes("not one of")));
  });

  it("rejects a missing required property", () => {
    const result = validateJsonOutput('{"confidence": 0.5}', ROLE_SCHEMA);
    assert.equal(result.success, false);
    assert.ok(result.issues?.some((issue) => issue.includes("missing required")));
  });

  it("rejects an unexpected property when additionalProperties is false", () => {
    const result = validateJsonOutput('{"role": "api", "why": "because"}', ROLE_SCHEMA);
    assert.equal(result.success, false);
    assert.ok(result.issues?.some((issue) => issue.includes("unexpected property")));
  });

  it("reports non-JSON without throwing", () => {
    const result = validateJsonOutput("I think this file is an API.", ROLE_SCHEMA);
    assert.equal(result.success, false);
    assert.equal(result.issues, undefined);
    assert.ok(result.error);
  });
});

// ---------------------------------------------------------------------------
// parseFallbackToolCall
// ---------------------------------------------------------------------------

const TOOLS: ToolDefinition[] = [
  {
    type: "function",
    function: { name: "read_file", description: "Read a file", parameters: { type: "object" } },
  },
];

describe("parseFallbackToolCall", () => {
  it("reads a tool call emitted as JSON", () => {
    const call = parseFallbackToolCall('{"tool": "read_file", "arguments": {"path": "a.ts"}}', TOOLS);
    assert.deepEqual(call, { name: "read_file", arguments: { path: "a.ts" } });
  });

  it("ignores a tool that was never offered", () => {
    assert.equal(parseFallbackToolCall('{"tool": "delete_everything", "arguments": {}}', TOOLS), null);
  });

  it("returns null for ordinary prose", () => {
    assert.equal(parseFallbackToolCall("The file exports two functions.", TOOLS), null);
  });
});

describe("estimateTokens", () => {
  it("scales with length", () => {
    assert.equal(estimateTokens(""), 0);
    assert.equal(estimateTokens("abcdefgh"), 2);
  });
});

// ---------------------------------------------------------------------------
// withRetry
// ---------------------------------------------------------------------------

describe("withRetry", () => {
  it("retries a 429 and returns the later success", async () => {
    let attempts = 0;
    const value = await withRetry(
      async () => {
        attempts++;
        if (attempts < 3) throw new AiRequestError("rate limited", 429, "");
        return "ok";
      },
      { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 2 },
    );
    assert.equal(value, "ok");
    assert.equal(attempts, 3);
  });

  it("does not retry a 400", async () => {
    let attempts = 0;
    await assert.rejects(
      withRetry(
        async () => {
          attempts++;
          throw new AiRequestError("bad request", 400, "");
        },
        { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 2 },
      ),
      /bad request/,
    );
    assert.equal(attempts, 1);
  });

  it("stops after maxRetries", async () => {
    let attempts = 0;
    await assert.rejects(
      withRetry(
        async () => {
          attempts++;
          throw new AiRequestError("server error", 503, "");
        },
        { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 2 },
      ),
      /server error/,
    );
    assert.equal(attempts, 3);
  });

  it("gives up immediately when the caller aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let attempts = 0;
    await assert.rejects(
      withRetry(
        async () => {
          attempts++;
          throw new AiRequestError("aborted", 503, "");
        },
        { maxRetries: 5, baseDelayMs: 1, maxDelayMs: 2, signal: controller.signal },
      ),
      /aborted/,
    );
    assert.equal(attempts, 1);
  });
});

// ---------------------------------------------------------------------------
// Client: request construction
// ---------------------------------------------------------------------------

describe("client request construction", () => {
  it("posts to the configured base URL with a bearer token", async () => {
    stubFetch(() => completion("hello"));
    const client = getAiClient();
    await client.complete({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] });

    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, "https://api.deepseek.com/v1/chat/completions");
    assert.equal(captured[0].body.model, "deepseek-v4");
  });

  it("downgrades a JSON Schema to json_object plus an instruction when unsupported", async () => {
    stubFetch(() => completion('{"role": "api"}'));
    const client = getAiClient();

    const response = await client.complete({
      model: "deepseek-v4",
      messages: [{ role: "user", content: "classify" }],
      responseFormat: {
        type: "json_schema",
        json_schema: { name: "role", strict: true, schema: { type: "object" } },
      },
    });

    const sent = captured[0].body;
    assert.deepEqual(sent.response_format, { type: "json_object" });
    assert.equal(sent.messages.length, 2);
    assert.match(sent.messages[1].content, /JSON Schema named "role"/);
    assert.ok(response.fallbacks.some((note) => note.includes("json_object")));
  });

  it("keeps a real JSON Schema when the provider supports one", async () => {
    applyEnv({ AI_DEEPSEEK_SUPPORTS_JSON_SCHEMA: "true" });
    stubFetch(() => completion('{"role": "api"}'));
    const client = getAiClient();

    const schema: ResponseFormat = {
      type: "json_schema",
      json_schema: { name: "role", strict: true, schema: { type: "object" } },
    };
    const response = await client.complete({
      model: "deepseek-v4",
      messages: [{ role: "user", content: "classify" }],
      responseFormat: schema,
    });

    assert.deepEqual(captured[0].body.response_format, schema);
    assert.deepEqual(response.fallbacks, []);
  });

  it("describes tools in the prompt when native tool calling is unavailable", async () => {
    applyEnv({ AI_DEEPSEEK_SUPPORTS_TOOL_CALLING: "false" });
    stubFetch(() => completion("done"));
    const client = getAiClient();

    const response = await client.complete({
      model: "deepseek-v4",
      messages: [{ role: "user", content: "read a file" }],
      tools: TOOLS,
    });

    assert.equal(captured[0].body.tools, undefined);
    assert.match(captured[0].body.messages[1].content, /read_file/);
    assert.ok(response.fallbacks.some((note) => note.includes("tool calling")));
  });

  it("asks for stream usage only when the provider reports it", async () => {
    stubFetch(() => completion("hi"));
    await getAiClient().complete({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] });
    assert.equal(captured[0].body.stream, false);
    assert.equal(captured[0].body.stream_options, undefined);
  });

  it("accepts a capability override from the environment", () => {
    applyEnv({ AI_DEEPSEEK_SUPPORTS_REASONING_EFFORT: "true" });
    const config = loadAiConfig();
    assert.equal(config.providers.deepseek.models["deepseek-v4"].capabilities.supportsReasoningEffort, true);
  });
});

// ---------------------------------------------------------------------------
// Client: accounting and quota
// ---------------------------------------------------------------------------

describe("client accounting", () => {
  it("records reported usage per model", async () => {
    stubFetch(() => completion("hello", { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 }));
    const client = getAiClient();
    await client.complete({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] });

    const metrics = client.getMetrics();
    assert.equal(metrics.requests, 1);
    assert.equal(metrics.totalTokens, 50);
    assert.equal(metrics.byModel["deepseek-v4"].promptTokens, 40);
    assert.deepEqual(client.getTokenStats(), { totalToday: 50, byModel: { "deepseek-v4": 50 } });
  });

  it("records a failure and rethrows", async () => {
    stubFetch(() => jsonResponse({ error: "nope" }, 400));
    const client = getAiClient();

    await assert.rejects(
      client.complete({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] }),
      (error: unknown) => error instanceof AiRequestError && error.status === 400,
    );
    assert.equal(client.getMetrics().failures, 1);
  });

  it("refuses to call the provider once the daily quota is spent", async () => {
    applyEnv({ AI_DEEPSEEK_DAILY_TOKEN_QUOTA: "20" });
    stubFetch(() => completion("hello", { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }));
    const client = getAiClient();

    await client.complete({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] });
    await assert.rejects(
      client.complete({ model: "deepseek-v4", messages: [{ role: "user", content: "again" }] }),
      /Daily token quota reached/,
    );
    assert.equal(captured.length, 1);
  });

  it("reports in-flight and queued requests", async () => {
    let release: (() => void) | undefined;
    stubFetch(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(completion("hi"));
        }),
    );
    const client = getAiClient();
    const pending = client.complete({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] });

    // The request passes two awaited rate-limit gates before it takes a slot.
    for (let tick = 0; tick < 50 && client.getRateLimitState().inFlight === 0; tick++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.equal(client.getRateLimitState().inFlight, 1);
    release?.();
    await pending;
    assert.equal(client.getRateLimitState().inFlight, 0);
  });
});

// ---------------------------------------------------------------------------
// Client: streaming and cancellation
// ---------------------------------------------------------------------------

describe("client streaming", () => {
  it("yields deltas and records usage from the final frame", async () => {
    stubFetch(() =>
      sseBody([
        'data: {"id":"s1","model":"deepseek-v4","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}\n\n',
        'data: {"id":"s1","model":"deepseek-v4","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"s1","model":"deepseek-v4","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const client = getAiClient();

    let text = "";
    for await (const chunk of client.stream({ model: "deepseek-v4", messages: [{ role: "user", content: "hi" }] })) {
      text += chunk.choices[0]?.delta.content ?? "";
    }

    assert.equal(text, "Hello");
    assert.equal(captured[0].body.stream, true);
    assert.equal(captured[0].body.stream_options?.include_usage, true);
    assert.equal(client.getMetrics().totalTokens, 5);
  });

  it("estimates usage when the provider never reports it", async () => {
    stubFetch(() =>
      sseBody(['data: {"id":"s2","model":"deepseek-v4","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n']),
    );
    const client = getAiClient();

    for await (const chunk of client.stream({ model: "deepseek-v4", messages: [{ role: "user", content: "1234" }] })) {
      void chunk;
    }

    const metrics = client.getMetrics();
    assert.equal(metrics.requests, 1);
    assert.ok(metrics.promptTokens > 0);
  });

  it("releases its slot and records a failure when the caller aborts", async () => {
    stubFetch((_request, init) => {
      if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return completion("never used");
    });
    const client = getAiClient();
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(async () => {
      for await (const chunk of client.stream({
        model: "deepseek-v4",
        messages: [{ role: "user", content: "hi" }],
        signal: controller.signal,
      })) {
        void chunk;
      }
    }, (error: unknown) => isAbortError(error));

    const state = client.getRateLimitState();
    assert.equal(state.inFlight, 0);
    assert.equal(client.getMetrics().failures, 1);
  });
});

// ---------------------------------------------------------------------------
// Tracing
// ---------------------------------------------------------------------------

describe("tracing", () => {
  it("stays off when LangSmith is unconfigured", () => {
    delete process.env.LANGSMITH_TRACING;
    delete process.env.LANGSMITH_API_KEY;
    assert.deepEqual(tracingStatus().on, false);
    assert.equal(traceConfig("test").tracingEnabled, false);
  });

  it("turns on only with both the flag and a key", () => {
    process.env.LANGSMITH_TRACING = "true";
    process.env.LANGSMITH_API_KEY = "lsv2_test";
    process.env.LANGSMITH_PROJECT = "cartograph-test";
    const status = tracingStatus();
    assert.equal(status.on, true);
    if (status.on) assert.equal(status.project, "cartograph-test");
  });
});
