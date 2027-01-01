import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { clearUserCredential, credentialSummary, encryptionConfigured, saveUserCredential } from "@/lib/ai/byok";
import { readEnvTrimmed } from "@/lib/ai/env";
import { checkPublicHost } from "@/lib/net/guard";

// Bring-your-own-key settings for one signed-in learner. The key is encrypted
// before it is stored and is never returned — only the last four characters.

export const maxDuration = 30;

export async function GET(): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const admin = createAdminSupabase();
  const summary = await credentialSummary(admin, userId);
  return NextResponse.json({
    ...summary,
    encryptionConfigured: encryptionConfigured(),
    serverKeyConfigured: Boolean(readEnvTrimmed("AI_API_KEY") || readEnvTrimmed("DEEPSEEK_API_KEY")),
  });
}

export async function POST(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!encryptionConfigured()) {
    return NextResponse.json({ error: "This deployment has no AI_KEY_ENCRYPTION_SECRET set, so keys cannot be stored." }, { status: 503 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (apiKey === "" || apiKey.length > 300) return NextResponse.json({ error: "apiKey is required" }, { status: 400 });
  const baseUrl = typeof body.baseUrl === "string" && body.baseUrl.trim() !== "" ? body.baseUrl.trim() : null;
  if (baseUrl !== null) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(baseUrl);
    } catch {
      parsed = null;
    }
    if (!parsed || !/^https?:$/.test(parsed.protocol)) {
      return NextResponse.json({ error: "baseUrl must be an http:// or https:// URL" }, { status: 400 });
    }
    const hostError = await checkPublicHost(parsed.hostname);
    if (hostError) return NextResponse.json({ error: `baseUrl ${hostError}` }, { status: 400 });
  }
  const model = typeof body.model === "string" && body.model.trim() !== "" ? body.model.trim().slice(0, 100) : null;

  const admin = createAdminSupabase();
  try {
    await saveUserCredential(admin, userId, { apiKey, baseUrl, model });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "saving the key failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, ...(await credentialSummary(admin, userId)) });
}

export async function DELETE(): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  await clearUserCredential(createAdminSupabase(), userId);
  return NextResponse.json({ ok: true });
}
