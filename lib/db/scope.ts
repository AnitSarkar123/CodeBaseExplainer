import { AsyncLocalStorage } from "node:async_hooks";

// Per-request database scope: when the signed-in user has supplied their own
// Postgres URL, data access for that request runs against their database.

export type DbScope = { url: string };

export const dbScope = new AsyncLocalStorage<DbScope>();

export function runWithDatabaseUrl<T>(url: string, fn: () => T): T {
  return dbScope.run({ url }, fn);
}

export function scopedDatabaseUrl(): string | null {
  return dbScope.getStore()?.url ?? null;
}
