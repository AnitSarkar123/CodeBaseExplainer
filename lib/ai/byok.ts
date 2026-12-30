import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types.ts";
import { getAiConfig, loadAiConfig, type AiConfig } from "./config.ts";
import { runWithAiConfig } from "./scope.ts";

// Bring-your-own-key: a signed-in learner can supply their own provider API
// key. The key is encrypted at rest (AES-256-GCM) with AI_KEY_ENCRYPTION_SECRET
// and only ever read server-side; the AI client is then scoped to that key
// for the duration of the request or worker job.

type Db = SupabaseClient<Database>;

export type UserCredential = {
  apiKey: string;
  baseUrl: string | null;
  model: string | null;
  last4: string;
};

export type CredentialSummary = {
  configured: boolean;
  last4: string | null;
  baseUrl: string | null;
  model: string | null;
  updatedAt: string | null;
};

function encryptionKey(): Buffer | null {
  const secret = process.env.AI_KEY_ENCRYPTION_SECRET;
  if (!secret || secret.trim() === "") return null;
  return createHash("sha256").update(secret).digest();
}

export function encryptionConfigured(): boolean {
  return encryptionKey() !== null;
}

function encrypt(plain: string): { ciphertext: string; last4: string } {
  const key = encryptionKey();
  if (!key) throw new Error("AI_KEY_ENCRYPTION_SECRET is not configured");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    ciphertext: [iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join("."),
    last4: plain.slice(-4),
  };
}

function decrypt(payload: string): string | null {
  const key = encryptionKey();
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

export async function saveUserCredential(
  db: Db,
  userId: string,
  input: { apiKey: string; baseUrl?: string | null; model?: string | null },
): Promise<void> {
  const { ciphertext, last4 } = encrypt(input.apiKey);
  const { error } = await db.from("user_ai_credentials").upsert(
    {
      user_id: userId,
      api_key_ciphertext: ciphertext,
      key_last4: last4,
      base_url: input.baseUrl?.trim() ? input.baseUrl.trim().replace(/\/+$/, "") : null,
      model: input.model?.trim() ? input.model.trim() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) throw new Error(`saving the API key failed: ${error.message}`);
}

export async function clearUserCredential(db: Db, userId: string): Promise<void> {
  const { error } = await db.from("user_ai_credentials").delete().eq("user_id", userId);
  if (error) throw new Error(`removing the API key failed: ${error.message}`);
}

export async function readUserCredential(db: Db, userId: string): Promise<UserCredential | null> {
  const { data, error } = await db
    .from("user_ai_credentials")
    .select("api_key_ciphertext, base_url, model, key_last4")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  const apiKey = decrypt(data.api_key_ciphertext);
  if (!apiKey) return null;
  return { apiKey, baseUrl: data.base_url, model: data.model, last4: data.key_last4 ?? "" };
}

export async function credentialSummary(db: Db, userId: string): Promise<CredentialSummary> {
  const { data } = await db
    .from("user_ai_credentials")
    .select("key_last4, base_url, model, updated_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (!data) return { configured: false, last4: null, baseUrl: null, model: null, updatedAt: null };
  return { configured: true, last4: data.key_last4, baseUrl: data.base_url, model: data.model, updatedAt: data.updated_at };
}

/** Clone the server's provider config with the learner's key (and optional endpoint/model). */
export function buildUserConfig(credential: UserCredential): AiConfig {
  const base = getAiConfig() ?? loadAiConfig();
  const config = structuredClone(base);
  const provider = config.providers[config.provider];
  if (!provider) throw new Error(`AI provider "${config.provider}" is not configured`);
  provider.apiKey = credential.apiKey;
  provider.dailyTokenQuota = 0;
  if (credential.baseUrl) provider.baseUrl = credential.baseUrl.replace(/\/+$/, "");
  if (credential.model) {
    const template = provider.models[provider.defaultModel] ?? Object.values(provider.models)[0];
    if (template && !provider.models[credential.model]) {
      provider.models[credential.model] = { id: credential.model, displayName: credential.model, capabilities: { ...template.capabilities } };
    }
    provider.defaultModel = credential.model;
    provider.explainModel = credential.model;
    provider.classifyModel = credential.model;
    provider.agentModel = credential.model;
    provider.wikiModel = credential.model;
    provider.lessonModel = credential.model;
    provider.verifyModel = credential.model;
  }
  return config;
}

/**
 * Run a request or job with the learner's own API key, when they have one.
 * Falls back to the server's configured key when they do not.
 */
export async function withUserAi<T>(db: Db, userId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!userId) return fn();
  const credential = await readUserCredential(db, userId).catch(() => null);
  if (!credential) return fn();
  return runWithAiConfig(buildUserConfig(credential), fn);
}
