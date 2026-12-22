import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../supabase/database.types.ts";

export type Db = SupabaseClient<Database>;

export type RepositoryRef = { owner: string; name: string };

// One tool context per analysis. The id is fixed at construction and is never
// taken from tool arguments, so a tool call cannot point the agent at another
// repository. The analysis row itself is read through the member client, so a
// caller outside the organization simply does not get a row back — that is the
// row-level policy working, not a where clause.
export class ToolContext {
  readonly db: Db;
  readonly analysisId: string;
  private cached:
    | { repository: RepositoryRef; commitSha: string; status: string }
    | undefined;

  constructor(db: Db, analysisId: string) {
    this.db = db;
    this.analysisId = analysisId;
  }

  async analysis(): Promise<{ repository: RepositoryRef; commitSha: string; status: string }> {
    if (this.cached) return this.cached;
    const { data, error } = await this.db
      .from("analyses")
      .select("status, commit_sha, projects(repo_owner, repo_name)")
      .eq("id", this.analysisId)
      .maybeSingle();
    if (error) throw new ToolAuthzError(`Reading the analysis failed: ${error.message}`);
    if (!data || !data.commit_sha || typeof data.projects?.repo_owner !== "string" || typeof data.projects?.repo_name !== "string") {
      throw new ToolAuthzError("analysis not found for this session — it either does not exist or your organization cannot read it");
    }
    this.cached = { repository: { owner: data.projects.repo_owner, name: data.projects.repo_name }, commitSha: data.commit_sha, status: data.status };
    return this.cached;
  }
}

export class ToolAuthzError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolAuthzError";
  }
}
