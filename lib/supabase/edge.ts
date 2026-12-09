import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { readEnv } from "../ai/env.ts";

/**
 * Creates a Supabase client for Edge Functions (Deno runtime) or Node.js.
 * No auth persistence, no cookies. Uses service_role for writes,
 * or passes through the Clerk token for reads.
 */
export function createEdgeSupabase(options?: {
  accessToken?: string;
  serviceRole?: boolean;
}): SupabaseClient<Database> {
  const url = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const key = options?.serviceRole
    ? readEnv("SUPABASE_SECRET_KEY")
    : readEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");

  if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set");
  if (!key) {
    throw new Error(
      options?.serviceRole
        ? "SUPABASE_SECRET_KEY is not set"
        : "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set",
    );
  }

  return createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      ...(options?.accessToken ? { detectSessionInUrl: false } : {}),
    },
    global: {
      headers: options?.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {},
    },
  });
}

/**
 * Creates a client that uses the service role key (bypasses RLS).
 * Only for worker internals that write on behalf of an organization.
 */
export function createEdgeAdminSupabase(): SupabaseClient<Database> {
  return createEdgeSupabase({ serviceRole: true });
}