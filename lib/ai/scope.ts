import { AsyncLocalStorage } from "node:async_hooks";
import type { AiClient } from "./client.ts";
import type { AiConfig } from "./config.ts";

// Per-request AI scope. The default deployment uses the server's provider key;
// a signed-in learner who supplied their own key gets a scoped config/client
// for the duration of their request instead of the shared singleton.

export type AiScope = { config: AiConfig; client?: AiClient };

export const aiScope = new AsyncLocalStorage<AiScope>();

export function runWithAiConfig<T>(config: AiConfig, fn: () => T): T {
  return aiScope.run({ config }, fn);
}
