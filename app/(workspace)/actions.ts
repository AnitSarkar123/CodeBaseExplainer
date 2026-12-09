"use server";

import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { PipelineError } from "@/lib/pipeline/github";
import { submitRepository } from "@/lib/pipeline/submit";
import { enqueueParseJob } from "@/lib/pipeline/queue";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";

export type FormState = { error: string | null };

// Pasting a URL creates the analysis and enqueues it, or, if this organization
// already has one for the repository, goes to it without running anything.
// The organization comes off the session token, never from the form.
export async function submitAnalysis(_previous: FormState, form: FormData): Promise<FormState> {
  const { orgId } = await auth();
  if (!orgId) return { error: "No active organization" };
  const url = form.get("url");
  if (typeof url !== "string" || !url.trim()) return { error: "Paste a GitHub repository URL" };

  const admin = createAdminSupabase();
  let analysisId: string;
  try {
    const submission = await submitRepository(admin, orgId, url);
    analysisId = submission.analysisId;
    if (submission.created) {
      const { data: analysis } = await admin
        .from("analyses")
        .select("commit_sha, projects(repo_owner, repo_name)")
        .eq("id", analysisId)
        .single();
      if (analysis?.commit_sha) {
        const repoUrl = `https://github.com/${analysis.projects.repo_owner}/${analysis.projects.repo_name}`;
        await enqueueParseJob(analysisId, repoUrl, analysis.commit_sha);
      }
    }
  } catch (error) {
    if (error instanceof PipelineError) return { error: error.message };
    throw error;
  }
  redirect(`/analyses/${analysisId}`);
}

// Re-running is only ever this: a deliberate act from the analysis itself.
export async function rerunAnalysis(analysisId: string): Promise<FormState> {
  // Visibility is the policy's call: another organization's analysis isn't
  // there to re-run. The writer below bypasses policies, so this read comes first.
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.from("analyses").select("id, commit_sha, projects(repo_owner, repo_name)").eq("id", analysisId).maybeSingle();
  if (error) throw new Error(`Couldn't read analysis: ${error.message}`);
  if (!data) return { error: "Analysis not found" };
  if (!data.commit_sha) return { error: "Analysis has no commit to re-run" };

  const repoUrl = `https://github.com/${data.projects.repo_owner}/${data.projects.repo_name}`;
  await enqueueParseJob(analysisId, repoUrl, data.commit_sha);
  return { error: null };
}
