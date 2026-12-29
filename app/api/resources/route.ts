import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";

// Organization resource snapshot for the dashboard: database size, artifact
// storage, AI token usage, queue state and analysis counts. Reads through the
// service-definer resource_report RPC; the RPC itself enforces organization
// membership from the Clerk JWT.

export const maxDuration = 30;

export async function GET(): Promise<Response> {
  const { userId, orgId } = await auth();
  if (!userId || !orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = await createServerSupabase();
  const report = await db.rpc("resource_report", { p_organization_id: orgId });
  if (report.error) return NextResponse.json({ error: "reading resource usage failed" }, { status: 500 });
  return NextResponse.json(report.data ?? {});
}
