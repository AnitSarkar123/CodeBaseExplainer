import { createAdminSupabase } from "../supabase/admin";
import { claimJob, type JobType } from "../supabase/queue";
import { inngest } from "./client";
import { runClaimedJob } from "@/scripts/worker";

const JOB_TYPES: JobType[] = ["parse", "generate_wiki", "generate_lesson", "verify_citations"];

export const drainQueue = inngest.createFunction(
  {
    id: "drain-job-queue",
    name: "Drain the job queue",
    triggers: [{ cron: "*/2 * * * *" }],
  },
  async ({ step }) => {
    const db = createAdminSupabase();
    const job = await step.run("claim-next", async () => claimJob(db, JOB_TYPES, 300));
    if (!job) return { ran: false };

    const outcome = await step.run(`run-${job.jobType}-${job.msgId}`, async () => {
      const controller = new AbortController();
      try {
        await runClaimedJob(db, "inngest", job, controller.signal);
        return "completed";
      } catch (error) {
        return `error: ${error instanceof Error ? error.message : String(error)}`;
      }
    });
    return { ran: true, msgId: job.msgId, jobType: job.jobType, outcome };
  },
);

export const functions = [drainQueue];
