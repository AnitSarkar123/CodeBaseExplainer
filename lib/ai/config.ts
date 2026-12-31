/**
 * Provider-independent AI configuration.
 *
 * The tables below are defaults, not assumptions. Every model role, the
 * endpoint, and each capability flag can be overridden per provider from the
 * environment, so pointing at a new OpenAI-compatible endpoint is configuration
 * rather than a code change. Credentials are read on the server only.
 */

import { readEnvBool, readEnvInt, readEnvTrimmed } from "./env.ts";
import { aiScope } from "./scope.ts";

export interface ProviderCapabilities {
  /** Whether the provider accepts `response_format: { type: "json_schema" }`. */
  supportsJsonSchema: boolean;
  /** Whether the provider accepts native `tools` / `tool_choice`. */
  supportsToolCalling: boolean;
  /** Whether the provider accepts `reasoning_effort`. */
  supportsReasoningEffort: boolean;
  /** Whether the provider accepts `verbosity`. */
  supportsVerbosity: boolean;
  /** Whether the provider reports reasoning tokens separately. */
  reportsReasoningTokens: boolean;
  /** Whether the provider accepts `stream_options: { include_usage: true }`. */
  supportsStreamUsage: boolean;
  /** Context window in tokens. */
  maxContextWindow: number;
  /** Output cap to use when a caller doesn't ask for one. */
  defaultMaxOutputTokens: number;
}

export type ReasoningEffort = "low" | "medium" | "high";

export interface ModelConfig {
  /** Model identifier as the provider understands it. */
  id: string;
  /** Human-readable name for logs and traces. */
  displayName: string;
  capabilities: ProviderCapabilities;
  defaultReasoningEffort?: ReasoningEffort;
  defaultVerbosity?: ReasoningEffort;
}

export interface ProviderConfig {
  /** Provider key, e.g. "deepseek" or "openai". */
  key: string;
  /** OpenAI-compatible base URL, without a trailing slash. */
  baseUrl: string;
  /** API key. Server-side only. */
  apiKey: string;
  /** Models known to this provider, keyed by model id. */
  models: Record<string, ModelConfig>;
  /** Fallback model when a role has no model of its own. */
  defaultModel: string;
  /** File and folder explanations. */
  explainModel: string;
  /** File role classification. */
  classifyModel: string;
  /** Agentic chat. */
  agentModel: string;
  /** Wiki generation. */
  wikiModel: string;
  /** Visual lesson generation. */
  lessonModel: string;
  /** Verification and fact-checking. */
  verifyModel: string;
  /** Token budget for prompts this app assembles. */
  contextWindowBudget: number;
  /** Maximum output tokens per request. */
  maxOutputTokens: number;
  /** Per-request timeout in milliseconds. */
  requestTimeoutMs: number;
  /** Maximum in-flight requests to this provider. */
  maxConcurrentRequests: number;
  /** Requests-per-minute ceiling. */
  requestsPerMinute: number;
  /** Tokens-per-minute ceiling. */
  tokensPerMinute: number;
  /** Tokens allowed per calendar day; 0 means no local cap. */
  dailyTokenQuota: number;
}

export interface LangSmithConfig {
  enabled: boolean;
  apiKey: string;
  project: string;
  endpoint: string;
}

export interface AiConfig {
  provider: string;
  providers: Record<string, ProviderConfig>;
  langsmith: LangSmithConfig;
}

/** Model roles every provider must name. */
export const MODEL_ROLE_FIELDS = [
  "defaultModel",
  "explainModel",
  "classifyModel",
  "agentModel",
  "wikiModel",
  "lessonModel",
  "verifyModel",
] as const;

export type ModelRoleField = (typeof MODEL_ROLE_FIELDS)[number];

const STRING_FIELDS = {
  baseUrl: "BASE_URL",
  apiKey: "API_KEY",
  defaultModel: "DEFAULT_MODEL",
  explainModel: "EXPLAIN_MODEL",
  classifyModel: "CLASSIFY_MODEL",
  agentModel: "AGENT_MODEL",
  wikiModel: "WIKI_MODEL",
  lessonModel: "LESSON_MODEL",
  verifyModel: "VERIFY_MODEL",
} as const;

type StringField = keyof typeof STRING_FIELDS;

const NUMBER_FIELDS = {
  contextWindowBudget: "CONTEXT_WINDOW_BUDGET",
  maxOutputTokens: "MAX_OUTPUT_TOKENS",
  requestTimeoutMs: "REQUEST_TIMEOUT_MS",
  maxConcurrentRequests: "MAX_CONCURRENT_REQUESTS",
  requestsPerMinute: "REQUESTS_PER_MINUTE",
  tokensPerMinute: "TOKENS_PER_MINUTE",
  dailyTokenQuota: "DAILY_TOKEN_QUOTA",
} as const;

type NumberField = keyof typeof NUMBER_FIELDS;

const CAPABILITY_FIELDS = {
  supportsJsonSchema: "SUPPORTS_JSON_SCHEMA",
  supportsToolCalling: "SUPPORTS_TOOL_CALLING",
  supportsReasoningEffort: "SUPPORTS_REASONING_EFFORT",
  supportsVerbosity: "SUPPORTS_VERBOSITY",
  reportsReasoningTokens: "REPORTS_REASONING_TOKENS",
  supportsStreamUsage: "SUPPORTS_STREAM_USAGE",
} as const;

type CapabilityField = keyof typeof CAPABILITY_FIELDS;

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEEPSEEK_CAPABILITIES: ProviderCapabilities = {
  // DeepSeek's OpenAI-compatible API takes `json_object` but not a JSON Schema
  // contract, so classification falls back to prompt-plus-validation by default.
  supportsJsonSchema: false,
  supportsToolCalling: true,
  supportsReasoningEffort: false,
  supportsVerbosity: false,
  reportsReasoningTokens: true,
  supportsStreamUsage: true,
  maxContextWindow: 128_000,
  defaultMaxOutputTokens: 8_192,
};

const OPENAI_CAPABILITIES: ProviderCapabilities = {
  supportsJsonSchema: true,
  supportsToolCalling: true,
  supportsReasoningEffort: false,
  supportsVerbosity: false,
  reportsReasoningTokens: false,
  supportsStreamUsage: true,
  maxContextWindow: 128_000,
  defaultMaxOutputTokens: 16_384,
};

const REASONING_CAPABILITIES: ProviderCapabilities = {
  ...OPENAI_CAPABILITIES,
  supportsReasoningEffort: true,
  reportsReasoningTokens: true,
  maxContextWindow: 200_000,
};

function makeModel(
  id: string,
  displayName: string,
  capabilities: ProviderCapabilities,
  defaults: { reasoning?: ReasoningEffort; verbosity?: ReasoningEffort } = {},
): ModelConfig {
  const config: ModelConfig = { id, displayName, capabilities: { ...capabilities } };
  if (defaults.reasoning) config.defaultReasoningEffort = defaults.reasoning;
  if (defaults.verbosity) config.defaultVerbosity = defaults.verbosity;
  return config;
}

function modelTable(entries: readonly ModelConfig[]): Record<string, ModelConfig> {
  const models: Record<string, ModelConfig> = {};
  for (const entry of entries) models[entry.id] = entry;
  return models;
}

function providerDefaults(): Record<string, ProviderConfig> {
  return {
    deepseek: {
      key: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "",
      models: modelTable([
        makeModel("deepseek-v4", "DeepSeek V4", DEEPSEEK_CAPABILITIES),
        makeModel("deepseek-v4-lite", "DeepSeek V4 Lite", DEEPSEEK_CAPABILITIES),
      ]),
      defaultModel: "deepseek-v4",
      explainModel: "deepseek-v4",
      classifyModel: "deepseek-v4-lite",
      agentModel: "deepseek-v4",
      wikiModel: "deepseek-v4",
      lessonModel: "deepseek-v4",
      verifyModel: "deepseek-v4-lite",
      contextWindowBudget: 100_000,
      maxOutputTokens: 8_192,
      requestTimeoutMs: 240_000,
      maxConcurrentRequests: 10,
      requestsPerMinute: 300,
      tokensPerMinute: 1_000_000,
      dailyTokenQuota: 100_000_000,
    },
    openai: {
      key: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      models: modelTable([
        makeModel("gpt-4o", "GPT-4o", OPENAI_CAPABILITIES),
        makeModel("gpt-4o-mini", "GPT-4o Mini", OPENAI_CAPABILITIES),
        makeModel("o1", "OpenAI o1", REASONING_CAPABILITIES, { reasoning: "medium" }),
        makeModel("o1-mini", "OpenAI o1-mini", REASONING_CAPABILITIES, { reasoning: "medium" }),
      ]),
      defaultModel: "gpt-4o",
      explainModel: "gpt-4o",
      classifyModel: "gpt-4o-mini",
      agentModel: "gpt-4o",
      wikiModel: "gpt-4o",
      lessonModel: "gpt-4o",
      verifyModel: "gpt-4o-mini",
      contextWindowBudget: 100_000,
      maxOutputTokens: 16_384,
      requestTimeoutMs: 60_000,
      maxConcurrentRequests: 10,
      requestsPerMinute: 500,
      tokensPerMinute: 2_000_000,
      dailyTokenQuota: 0,
    },
  };
}

/** `deepseek` -> `AI_DEEPSEEK`. */
function envPrefix(providerKey: string): string {
  return `AI_${providerKey.toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * A model id the table doesn't list still needs capabilities. It inherits the
 * provider default's flags with its own id, which is honest — the app doesn't
 * know better — and stays overridable in one place.
 */
function ensureModel(provider: ProviderConfig, modelId: string): ModelConfig {
  const known = provider.models[modelId];
  if (known) return known;
  const base = provider.models[provider.defaultModel] ?? Object.values(provider.models)[0];
  const inferred: ModelConfig = {
    id: modelId,
    displayName: modelId,
    capabilities: { ...base.capabilities },
  };
  if (base.defaultReasoningEffort) inferred.defaultReasoningEffort = base.defaultReasoningEffort;
  if (base.defaultVerbosity) inferred.defaultVerbosity = base.defaultVerbosity;
  provider.models[modelId] = inferred;
  return inferred;
}

function applyCapabilityOverrides(provider: ProviderConfig, prefix: string): void {
  const overrides: Partial<Record<CapabilityField, boolean>> = {};
  for (const field of Object.keys(CAPABILITY_FIELDS) as CapabilityField[]) {
    const value = readEnvBool(`${prefix}_${CAPABILITY_FIELDS[field]}`);
    if (value !== undefined) overrides[field] = value;
  }
  const maxContextWindow = readEnvInt(`${prefix}_MAX_CONTEXT_WINDOW`);
  const defaultMaxOutputTokens = readEnvInt(`${prefix}_DEFAULT_MAX_OUTPUT_TOKENS`);

  for (const model of Object.values(provider.models)) {
    for (const field of Object.keys(overrides) as CapabilityField[]) {
      model.capabilities[field] = overrides[field] as boolean;
    }
    if (maxContextWindow !== undefined) model.capabilities.maxContextWindow = maxContextWindow;
    if (defaultMaxOutputTokens !== undefined) model.capabilities.defaultMaxOutputTokens = defaultMaxOutputTokens;
  }
}

function applyEnvOverrides(provider: ProviderConfig, prefix: string): void {
  for (const field of Object.keys(STRING_FIELDS) as StringField[]) {
    const value = readEnvTrimmed(`${prefix}_${STRING_FIELDS[field]}`);
    if (value === undefined) continue;
    provider[field] = field === "baseUrl" ? value.replace(/\/+$/, "") : value;
  }

  for (const field of Object.keys(NUMBER_FIELDS) as NumberField[]) {
    const value = readEnvInt(`${prefix}_${NUMBER_FIELDS[field]}`);
    if (value !== undefined) provider[field] = value;
  }

  applyCapabilityOverrides(provider, prefix);

  // Role models that aren't in the table still need an entry, and the table is
  // read before any request is built.
  for (const field of MODEL_ROLE_FIELDS) ensureModel(provider, provider[field]);
}

/** Read AI configuration from the environment. Server-side only. */
export function loadAiConfig(): AiConfig {
  const providerKey = readEnvTrimmed("AI_PROVIDER") ?? "deepseek";
  const providers = providerDefaults();
  const active = providers[providerKey];
  if (!active) {
    throw new Error(
      `Unknown AI provider "${providerKey}". Configured providers: ${Object.keys(providers).join(", ")}`,
    );
  }

  applyEnvOverrides(active, envPrefix(providerKey));

  const langsmithApiKey = readEnvTrimmed("LANGSMITH_API_KEY") ?? "";
  const langsmithEnabled = readEnvBool("LANGSMITH_TRACING") === true && langsmithApiKey.length > 0;

  return {
    provider: providerKey,
    providers,
    langsmith: {
      enabled: langsmithEnabled,
      apiKey: langsmithApiKey,
      project: readEnvTrimmed("LANGSMITH_PROJECT") ?? "cartograph",
      endpoint: readEnvTrimmed("LANGSMITH_ENDPOINT") ?? "https://api.smith.langchain.com",
    },
  };
}

export function getActiveProvider(config: AiConfig): ProviderConfig {
  const provider = config.providers[config.provider];
  if (!provider) throw new Error(`Active AI provider "${config.provider}" is not configured`);
  return provider;
}

/** Capabilities for a model id; infers from the provider default when unlisted. */
export function getModelConfig(config: AiConfig, modelId: string): ModelConfig {
  return ensureModel(getActiveProvider(config), modelId);
}

/**
 * Throws when the active provider can't serve a request at all. Roles are
 * checked for presence rather than table membership, since an override may name
 * a model the defaults don't list.
 */
export function validateAiConfig(config: AiConfig): void {
  const provider = getActiveProvider(config);
  if (!provider.apiKey) {
    throw new Error(
      `AI provider "${provider.key}" needs an API key. Set ${envPrefix(provider.key)}_API_KEY.`,
    );
  }
  for (const field of MODEL_ROLE_FIELDS) {
    if (!provider[field]?.trim()) {
      throw new Error(`AI provider "${provider.key}" has no model set for ${field}`);
    }
  }
  if (provider.maxConcurrentRequests < 1) {
    throw new Error(`AI provider "${provider.key}" needs maxConcurrentRequests of at least 1`);
  }
  if (provider.requestTimeoutMs < 1) {
    throw new Error(`AI provider "${provider.key}" needs a positive requestTimeoutMs`);
  }
  if (provider.tokensPerMinute < 1 || provider.requestsPerMinute < 1) {
    throw new Error(`AI provider "${provider.key}" needs positive rate limits`);
  }
}

let configInstance: AiConfig | null = null;

/** The configuration loaded at startup, if any. */
export function getAiConfig(): AiConfig | null {
  const scoped = aiScope.getStore();
  return scoped?.config ?? configInstance;
}

export function setAiConfig(config: AiConfig | null): void {
  configInstance = config;
}
