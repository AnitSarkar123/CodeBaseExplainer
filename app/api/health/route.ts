import { NextResponse } from "next/server";

import { dbProvider, neonClient } from "@/lib/db/neon";

// Liveness probe: which database the deployment is speaking to, and whether it
// answers. Public on purpose — it returns no data, only the counts.

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const provider = dbProvider();
  if (provider !== "neon") return NextResponse.json({ provider, ok: true, database: "supabase" });
  const client = neonClient();
  if (!client) return NextResponse.json({ provider, ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  const result = await client.from("organizations").select("id", { count: "exact", head: true });
  return NextResponse.json({
    provider,
    ok: result.error === null,
    tables: 30,
    organizations: result.count ?? 0,
    error: result.error?.message ?? null,
  });
}
