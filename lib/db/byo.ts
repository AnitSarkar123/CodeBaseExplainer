import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types.ts";
import { runWithDatabaseUrl } from "./scope.ts";

// Bring-your-own-database: a signed-in learner can point their data at their
// own Postgres (Neon) instance, keep several such databases and switch which
// one is active. URLs are encrypted at rest with the same server-side secret
// as the AI key and are only ever read server-side.

type Db = SupabaseClient<Database>;

export type DatabaseEntry = {
  id: string;
  label: string;
  host: string | null;
  last4: string | null;
  active: boolean;
  updatedAt: string;
};

export type DatabaseSummary = {
  configured: boolean;
  host: string | null;
  updatedAt: string | null;
  activeId: string | null;
  databases: DatabaseEntry[];
};

function secretKey(): Buffer | null {
  const secret = process.env.AI_KEY_ENCRYPTION_SECRET?.trim();
  if (!secret) return null;
  return createHash("sha256").update(`${secret}:database`).digest();
}

export function databaseEncryptionReady(): boolean {
  return secretKey() !== null;
}

function encrypt(url: string): { ciphertext: string; last4: string } {
  const key = secretKey();
  if (!key) throw new Error("AI_KEY_ENCRYPTION_SECRET is not configured");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(url, "utf8"), cipher.final()]);
  return {
    ciphertext: [iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join("."),
    last4: url.slice(-4),
  };
}

function decrypt(payload: string): string | null {
  const key = secretKey();
  if (!key) return null;
  const [ivB64, tagB64, dataB64] = payload.split(".");
  if (!ivB64 || !tagB64 || !dataB64) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * Add (or refresh) a database and make it the active one. The same host is
 * updated in place instead of being listed twice.
 */
export async function saveUserDatabaseUrl(db: Db, userId: string, url: string, label?: string): Promise<void> {
  const { ciphertext, last4 } = encrypt(url);
  const host = hostOf(url);
  const now = new Date().toISOString();

  const existing = host
    ? await db.from("user_database_urls").select("id").eq("user_id", userId).eq("host", host).maybeSingle()
    : { data: null };
  await db.from("user_database_urls").update({ active: false }).eq("user_id", userId).eq("active", true);

  if (existing.data) {
    const { error } = await db
      .from("user_database_urls")
      .update({
        url_ciphertext: ciphertext,
        url_last4: last4,
        ...(label ? { label } : {}),
        active: true,
        updated_at: now,
      })
      .eq("id", existing.data.id);
    if (error) throw new Error(`saving the database URL failed: ${error.message}`);
    return;
  }

  const { error } = await db.from("user_database_urls").insert({
    user_id: userId,
    url_ciphertext: ciphertext,
    url_last4: last4,
    label: label ?? host ?? "database",
    host,
    active: true,
    updated_at: now,
  });
  if (error) throw new Error(`saving the database URL failed: ${error.message}`);
}

export async function listUserDatabases(db: Db, userId: string): Promise<DatabaseEntry[]> {
  const { data } = await db
    .from("user_database_urls")
    .select("id, label, host, url_last4, active, updated_at")
    .eq("user_id", userId)
    .order("active", { ascending: false })
    .order("updated_at", { ascending: false });
  return (data ?? []).map((row) => ({
    id: row.id,
    label: row.label ?? row.host ?? "database",
    host: row.host,
    last4: row.url_last4,
    active: row.active,
    updatedAt: row.updated_at,
  }));
}

export async function activateUserDatabase(db: Db, userId: string, id: string): Promise<boolean> {
  const found = await db.from("user_database_urls").select("id").eq("id", id).eq("user_id", userId).maybeSingle();
  if (!found.data) return false;
  await db.from("user_database_urls").update({ active: false }).eq("user_id", userId).eq("active", true);
  const { error } = await db
    .from("user_database_urls")
    .update({ active: true, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId);
  return !error;
}

export async function removeUserDatabase(db: Db, userId: string, id: string): Promise<void> {
  const target = await db.from("user_database_urls").select("active").eq("id", id).eq("user_id", userId).maybeSingle();
  const { error } = await db.from("user_database_urls").delete().eq("id", id).eq("user_id", userId);
  if (error) throw new Error(`removing the database failed: ${error.message}`);
  if (target.data?.active) {
    const rest = await listUserDatabases(db, userId);
    if (rest[0]) {
      await db.from("user_database_urls").update({ active: true }).eq("id", rest[0].id).eq("user_id", userId);
    }
  }
}

export async function clearUserDatabaseUrl(db: Db, userId: string): Promise<void> {
  const { error } = await db.from("user_database_urls").delete().eq("user_id", userId);
  if (error) throw new Error(`removing the database URL failed: ${error.message}`);
}

/** The active database's URL, or the most recently used one if none is marked. */
export async function readUserDatabaseUrl(db: Db, userId: string): Promise<string | null> {
  const { data, error } = await db
    .from("user_database_urls")
    .select("url_ciphertext")
    .eq("user_id", userId)
    .order("active", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return decrypt(data.url_ciphertext);
}

export async function databaseSummary(db: Db, userId: string): Promise<DatabaseSummary> {
  const databases = await listUserDatabases(db, userId);
  const active = databases.find((entry) => entry.active) ?? null;
  return {
    configured: active !== null,
    host: active?.host ?? null,
    updatedAt: active?.updatedAt ?? null,
    activeId: active?.id ?? null,
    databases,
  };
}

/** Run a request or job against the learner's active database, when they have one. */
export async function withUserDatabase<T>(db: Db, userId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!userId) return fn();
  const url = await readUserDatabaseUrl(db, userId).catch(() => null);
  if (!url) return fn();
  return runWithDatabaseUrl(url, fn);
}
