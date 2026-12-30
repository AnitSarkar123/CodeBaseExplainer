import { Pool } from "pg";
import { createSqlClient, type SqlClient } from "./neon-client.ts";

// The Neon connection. `pg` (node-postgres) is the driver Neon recommends for
// serverful/Next.js Node runtimes: the app and the standalone worker both sit
// on Node, and a pool is reused across requests. DATABASE_URL is the pooled
// connection string; migrations use DATABASE_URL_UNPOOLED (see
// scripts/neon-migrate.ts).

export type DbProvider = "neon" | "supabase";

export function dbProvider(): DbProvider {
  const raw = (process.env.DB_PROVIDER ?? "").trim().toLowerCase();
  if (raw === "neon" || raw === "supabase") return raw;
  return neonUrl() ? "neon" : "supabase";
}

export function neonUrl(): string | null {
  const url = process.env.DATABASE_URL?.trim();
  return url && url !== "" ? url : null;
}

declare global {
  var __cartographNeonPools: Map<string, Pool> | undefined;
}

function pools(): Map<string, Pool> {
  globalThis.__cartographNeonPools ??= new Map();
  return globalThis.__cartographNeonPools;
}

export function poolFor(url: string): Pool {
  const existing = pools().get(url);
  if (existing) return existing;
  const local = /localhost|127\.0\.0\.1/.test(url) || /sslmode=disable/.test(url);
  const pool = new Pool({
    connectionString: url,
    max: 5,
    idleTimeoutMillis: 30_000,
    ssl: local ? false : { rejectUnauthorized: false },
  });
  pools().set(url, pool);
  return pool;
}

/** Decode the Clerk session token's claims without verifying (the DB policy reads them). */
export function decodeJwtClaims(token: string | null): Record<string, unknown> | null {
  if (!token) return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(base64, "base64").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * A Supabase-shaped client over Neon. With `claims`, every query runs in a
 * transaction as the `authenticated` role with the Clerk claims set, so the
 * row policies from the migrations decide visibility exactly as on Supabase.
 */
export function neonClient(claims: Record<string, unknown> | null = null, url: string | null = neonUrl()): SqlClient | null {
  const resolved = url ?? neonUrl();
  if (!resolved) return null;
  return createSqlClient(poolFor(resolved), claims);
}
