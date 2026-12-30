import { randomUUID } from "node:crypto";
import { neonClient } from "../lib/db/neon.ts";

// End-to-end proof for the Neon service: admin writes, embedded read, member
// visibility through the row policies, and one queue round trip.

type Result = { data: unknown; error: { message: string } | null; count?: number | null };

function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? " — " + detail : ""}`);
  if (!ok) process.exitCode = 1;
}

async function main(): Promise<void> {
  const admin = neonClient();
  if (!admin) throw new Error("DATABASE_URL is not set");

  const org = `smoke-org-${Date.now()}`;
  const projectId = randomUUID();
  const analysisId = randomUUID();
  const fileId = randomUUID();

  const inserted = (await admin.from("organizations").insert({ id: org })) as Result;
  check("admin insert organization", inserted.error === null, inserted.error?.message);

  const project = (await admin.from("projects").insert({
    id: projectId,
    organization_id: org,
    repo_owner: "smoke",
    repo_name: "repo",
  })) as Result;
  check("admin insert project", project.error === null, project.error?.message);

  const analysis = (await admin.from("analyses").insert({
    id: analysisId,
    organization_id: org,
    project_id: projectId,
    status: "complete",
    commit_sha: "deadbeef",
    stage: "store",
    coverage: {},
    detected_projects: [],
    schema_version: 1,
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  })) as Result;
  check("admin insert analysis", analysis.error === null, analysis.error?.message);

  const file = (await admin.from("files").insert({
    id: fileId,
    organization_id: org,
    analysis_id: analysisId,
    path: "src/index.ts",
    skip_reason: "binary",
    skip_detail: "smoke",
  })) as Result;
  check("admin insert file", file.error === null, file.error?.message);

  const embedded = (await admin
    .from("analyses")
    .select("id, commit_sha, projects(repo_owner, repo_name)")
    .eq("organization_id", org)
    .maybeSingle()) as Result;
  const row = embedded.data as { id: string; projects?: { repo_owner: string } } | null;
  check("embedded select resolves the project", row?.projects?.repo_owner === "smoke", JSON.stringify(row));

  const member = neonClient({ sub: "smoke-user", o: { id: org } });
  if (!member) throw new Error("member client missing");
  const mine = (await member.from("analyses").select("id").eq("organization_id", org)) as Result;
  check("member sees their organization's row", mine.error === null && Array.isArray(mine.data) && mine.data.length === 1, mine.error?.message);

  const stranger = neonClient({ sub: "other-user", o: { id: "other-org" } });
  if (!stranger) throw new Error("stranger client missing");
  const theirs = (await stranger.from("analyses").select("id").eq("organization_id", org)) as Result;
  check(
    "other organization sees none (row policy)",
    theirs.error === null && Array.isArray(theirs.data) && theirs.data.length === 0,
    theirs.error?.message ?? JSON.stringify(theirs.data),
  );

  const enqueued = (await admin.rpc("enqueue_job", {
    p_organization_id: org,
    p_job_type: "parse",
    p_idempotency_key: `smoke-${Date.now()}`,
    p_payload: { smoke: true },
    p_analysis_id: analysisId,
  })) as Result;
  const job = Array.isArray(enqueued.data) ? (enqueued.data[0] as { msg_id?: number | string } | undefined) : undefined;
  check("queue enqueue_job", enqueued.error === null && job?.msg_id !== undefined && String(job.msg_id) !== "", enqueued.error?.message ?? JSON.stringify(enqueued.data));

  const claimed = (await admin.rpc("claim_next_job", { p_job_types: ["parse"], p_lease_seconds: 60 })) as Result;
  const claimedJob = Array.isArray(claimed.data) ? (claimed.data[0] as { msg_id?: number | string } | undefined) : undefined;
  check("queue claim_next_job", claimed.error === null && String(claimedJob?.msg_id) === String(job?.msg_id), claimed.error?.message ?? JSON.stringify(claimed.data));

  const removed = (await admin.from("organizations").delete().eq("id", org)) as Result;
  check("cleanup (cascade delete)", removed.error === null, removed.error?.message);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
