import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";

// Global repository search over the stored index: file paths and symbol names
// for one analysis. The same index the map and source explorer read; nothing
// new is written.

export const maxDuration = 30;

type SymbolRow = {
  name: string;
  kind: string;
  file: { path: string } | { path: string }[] | null;
};

export async function GET(request: Request): Promise<Response> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const analysisId = params.get("analysisId");
  const raw = (params.get("q") ?? "").trim();
  if (!analysisId) return NextResponse.json({ error: "analysisId is required" }, { status: 400 });
  if (raw.length < 2) return NextResponse.json({ files: [], symbols: [] });
  const term = raw.slice(0, 80);
  const pattern = `%${term.replace(/[%_]/g, (match) => `\\${match}`)}%`;

  const db = await createServerSupabase();
  const [files, symbols] = await Promise.all([
    db.from("files").select("path").eq("analysis_id", analysisId).ilike("path", pattern).order("path").limit(8),
    db.from("symbols").select("name, kind, file:files(path)").eq("analysis_id", analysisId).ilike("name", pattern).order("name").limit(10),
  ]);
  if (files.error) return NextResponse.json({ error: "searching files failed" }, { status: 500 });
  if (symbols.error) return NextResponse.json({ error: "searching symbols failed" }, { status: 500 });

  return NextResponse.json({
    files: (files.data ?? []).map((row) => ({ path: row.path })),
    symbols: (symbols.data ?? []).map((row: SymbolRow) => {
      const file = Array.isArray(row.file) ? row.file[0] : row.file;
      return { name: row.name, kind: row.kind, path: file?.path ?? "" };
    }),
  });
}
