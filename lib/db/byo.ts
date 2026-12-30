import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types.ts";
import { runWithDatabaseUrl } from "./scope.ts";

// Bring-your-own-database: a signed-in learner can point their data at their
// own Postgres (Neon) instance. The URL is encrypted at rest with the same
// server-side secret as the AI key and is only ever read server-side.

type Db = SupabaseClient<Database>;

export type DatabaseSummary = {
  configured: boolean;
  host: string | null;
  updatedAt: string | null;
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

export async function saveUserDatabaseUrl(db: Db, userId: string, url: string): Promise<void> {
  const { ciphertext, last4 } = encrypt(url);
  const { error } = await db.from("user_database_urls").upsert(
    { user_id: userId, url_ciphertext: ciphertext, url_last4: last4, updated_at: new Date().toISOString() },
    { onConflict: "user_id" },
  );
  if (error) throw new Error(`saving the database URL failed: ${error.message}`);
}

export async function clearUserDatabaseUrl(db: Db, userId: string): Promise<void> {
  const { error } = await db.from("user_database_urls").delete().eq("user_id", userId);
  if (error) throw new Error(`removing the database URL failed: ${error.message}`);
}

export async function readUserDatabaseUrl(db: Db, userId: string): Promise<string | null> {
  const { data, error } = await db
    .from("user_database_urls")
    .select("url_ciphertext")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return decrypt(data.url_ciphertext);
}

export async function databaseSummary(db: Db, userId: string): Promise<DatabaseSummary> {
  const { data } = await db
    .from("user_database_urls")
    .select("url_ciphertext, updated_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (!data) return { configured: false, host: null, updatedAt: null };
  const url = decrypt(data.url_ciphertext);
  return { configured: url !== null, host: url ? hostOf(url) : null, updatedAt: data.updated_at };
}

/** Run a request or job against the learner's own database, when they have one. */
export async function withUserDatabase<T>(db: Db, userId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!userId) return fn();
  const url = await readUserDatabaseUrl(db, userId).catch(() => null);
  if (!url) return fn();
  return runWithDatabaseUrl(url, fn);
}

