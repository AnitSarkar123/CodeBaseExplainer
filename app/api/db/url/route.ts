import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { activateUserDatabase, clearUserDatabaseUrl, databaseEncryptionReady, databaseSummary, listUserDatabases, removeUserDatabase, saveUserDatabaseUrl } from "@/lib/db/byo";
import { checkPublicHost } from "@/lib/net/guard";
import { poolFor } from "@/lib/db/neon";
import { applyNeonSchema } from "@/lib/db/schema";
import { createUserBranch, provisionConfigured } from "@/lib/db/neon-provision";
import { createAdminSupabase } from "@/lib/supabase/admin";

// Bring-your-own-database: the signed-in learner can point their data at their
// own Postgres (Neon) database. The URL is validated, the schema is created on
// it, then it is stored encrypted. Only the host is ever returned.

export const maxDuration = 60;

export async function GET(): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const admin = createAdminSupabase();
  return NextResponse.json({
    ...(await databaseSummary(admin, userId)),
    encryptionConfigured: databaseEncryptionReady(),
    provisionConfigured: provisionConfigured(),
  });
}

export async function POST(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!databaseEncryptionReady()) {
    return NextResponse.json({ error: "AI_KEY_ENCRYPTION_SECRET is not configured on the server." }, { status: 503 });
  }
  let body: { url?: unknown; create?: unknown; activate?: unknown };
  try {
    body = (await request.json()) as { url?: unknown; create?: unknown; activate?: unknown };
  } catch {
    return NextResponse.json({ error: "expected a JSON body" }, { status: 400 });
  }
  if (typeof body.activate === "string" && body.activate !== "") {
    const admin = createAdminSupabase();
    const changed = await activateUserDatabase(admin, userId, body.activate);
    if (!changed) return NextResponse.json({ error: "database not found" }, { status: 404 });
    return NextResponse.json({ ok: true, ...(await databaseSummary(admin, userId)) });
  }
  if (body.create === true) {
    if (!provisionConfigured()) {
      return NextResponse.json({ error: "This deployment has no NEON_API_KEY set, so it cannot create databases." }, { status: 503 });
    }
    const admin = createAdminSupabase();
    const owned = await listUserDatabases(admin, userId);
    if (owned.length >= 3) {
      return NextResponse.json({ error: "You already have 3 databases. Remove one before creating another." }, { status: 429 });
    }
    try {
      const created = await createUserBranch(userId);
      await saveUserDatabaseUrl(admin, userId, created.url);
      return NextResponse.json({ ok: true, tables: created.tables, ...(await databaseSummary(admin, userId)) });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "creating the database failed" }, { status: 502 });
    }
  }
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!/^postgres(ql)?:\/\//.test(url) || url.length > 1000) {
    return NextResponse.json({ error: "url must be a postgres:// connection string" }, { status: 400 });
  }

  const admin = createAdminSupabase();
  const existingDatabases = await listUserDatabases(admin, userId);
  if (existingDatabases.length >= 10) {
    return NextResponse.json({ error: "You already have 10 databases. Remove one first." }, { status: 429 });
  }
  let dbHost = "";
  try {
    dbHost = new URL(url).hostname;
  } catch {
    return NextResponse.json({ error: "url is not a valid connection string" }, { status: 400 });
  }
  const dbHostError = await checkPublicHost(dbHost);
  if (dbHostError) return NextResponse.json({ error: `the database host ${dbHostError}` }, { status: 400 });

  try {
    const check = await poolFor(url).query("select 1 as ok");
    if (check.rows.length === 0) throw new Error("connection returned nothing");
  } catch (error) {
    return NextResponse.json({ error: `could not connect: ${error instanceof Error ? error.message : "unknown error"}` }, { status: 400 });
  }

  const schema = await applyNeonSchema(url);
  if (schema.failed) return NextResponse.json({ error: `schema setup failed: ${schema.failed}` }, { status: 500 });

  await saveUserDatabaseUrl(admin, userId, url);
  return NextResponse.json({ ok: true, tables: schema.tables, ...(await databaseSummary(admin, userId)) });
}

export async function DELETE(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  const admin = createAdminSupabase();
  if (id) await removeUserDatabase(admin, userId, id);
  else await clearUserDatabaseUrl(admin, userId);
  return NextResponse.json({ ok: true, ...(await databaseSummary(admin, userId)) });
}
