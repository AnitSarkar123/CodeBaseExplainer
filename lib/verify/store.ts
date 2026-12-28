import type { Db } from "../agent/context.ts";
import type { Json } from "../supabase/database.types.ts";
import type { VerificationReport } from "./types.ts";

// Storage for verification reports. One row per (analysis, kind, ref); a
// re-verification replaces the previous report.

export async function saveVerificationReport(
  db: Db,
  target: { analysisId: string; organizationId: string },
  report: VerificationReport,
  model: string | null = null,
): Promise<void> {
  const { error } = await db.from("verification_reports").upsert(
    {
      organization_id: target.organizationId,
      analysis_id: target.analysisId,
      content_kind: report.contentKind,
      content_ref: report.contentRef,
      status: report.status,
      summary: report.summary as unknown as Json,
      report: report as unknown as Json,
      attempts: report.attempts,
      corrected: report.corrected,
      model,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "analysis_id,content_kind,content_ref" },
  );
  if (error) throw new Error(`saving the verification report failed: ${error.message}`);
}

export type StoredReport = {
  contentKind: string;
  contentRef: string;
  status: string;
  summary: Json;
  report: VerificationReport;
  attempts: number;
  corrected: boolean;
  updatedAt: string;
};

export async function readVerificationReports(db: Db, analysisId: string): Promise<StoredReport[]> {
  const { data, error } = await db
    .from("verification_reports")
    .select("content_kind, content_ref, status, summary, report, attempts, corrected, updated_at")
    .eq("analysis_id", analysisId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(`reading verification reports failed: ${error.message}`);
  return (data ?? []).map((row) => ({
    contentKind: row.content_kind,
    contentRef: row.content_ref,
    status: row.status,
    summary: row.summary,
    report: row.report as unknown as VerificationReport,
    attempts: row.attempts,
    corrected: row.corrected,
    updatedAt: row.updated_at,
  }));
}
