/**
 * Environment access that works in both Node.js and Deno.
 *
 * Supabase Edge Functions run on Deno, where `process` doesn't exist; Next.js
 * runs on Node, where `Deno` doesn't. Reading through here keeps the AI layer
 * runnable in both without a build-time branch. Server-only by construction:
 * nothing in this module is imported by a client component.
 */

declare const Deno: { env: { get: (key: string) => string | undefined } } | undefined;

/** Read an environment variable in either runtime; undefined when unset. */
export function readEnv(key: string): string | undefined {
  if (typeof Deno !== "undefined") {
    const value = Deno.env.get(key);
    if (value !== undefined) return value;
  }
  if (typeof process !== "undefined" && process.env) return process.env[key];
  return undefined;
}

/** Read a trimmed environment variable, treating an empty string as unset. */
export function readEnvTrimmed(key: string): string | undefined {
  const value = readEnv(key)?.trim();
  return value ? value : undefined;
}

/** Read a non-negative integer environment variable; undefined when unset or invalid. */
export function readEnvInt(key: string): number | undefined {
  const raw = readEnvTrimmed(key);
  if (raw === undefined) return undefined;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Read a boolean environment variable ("true"/"1"/"false"/"0"). */
export function readEnvBool(key: string): boolean | undefined {
  const raw = readEnvTrimmed(key)?.toLowerCase();
  if (raw === undefined) return undefined;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return undefined;
}
