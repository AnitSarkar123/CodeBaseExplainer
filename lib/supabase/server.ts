import { auth } from "@clerk/nextjs/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { dbProvider, decodeJwtClaims, neonClient, neonUrl } from "@/lib/db/neon";
import { scopedDatabaseUrl } from "@/lib/db/scope";
import { env } from "@/lib/env";
import type { Database } from "./database.types";
import { resilientFetch } from "./resilient-fetch";

// Every request carries the Clerk session token, so policies can read the
// organization claim off it. Supabase never owns a session here: passing
// `accessToken` disables supabase-js's own auth and cookie handling.
export async function createServerSupabase(): Promise<SupabaseClient<Database>> {
  const { getToken } = await auth();
  const scoped = scopedDatabaseUrl();
  if (scoped || dbProvider() === "neon") {
    const client = neonClient(decodeJwtClaims(await getToken()), scoped ?? neonUrl());
    if (!client) throw new Error("DATABASE_URL is not set");
    // The Neon shim implements the builder surface this codebase uses.
    return client as unknown as SupabaseClient<Database>;
  }
  return createClient<Database>(
    env("NEXT_PUBLIC_SUPABASE_URL"),
    env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    { accessToken: async () => (await getToken()) ?? null, global: { fetch: resilientFetch } },
  );
}
