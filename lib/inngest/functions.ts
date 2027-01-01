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
    const started = Date.now();
    const ran: string[] = [];
    // One cron tick drains as much of the queue as fits in the function's
    // time budget, so a burst of jobs does not wait two minutes per job.
    for (let i = 0; i < 8; i += 1) {
      if (Date.now() - started > 240_000) break;
      const job = await step.run(`claim-${i}`, async () => claimJob(db, JOB_TYPES, 120));
      if (!job) break;
      const outcome = await step.run(`run-${i}-${job.jobType}-${job.msgId}`, async () => {
        const controller = new AbortController();
        try {
          await runClaimedJob(db, "inngest", job, controller.signal);
          return "completed";
        } catch (error) {
          return `error: ${error instanceof Error ? error.message : String(error)}`;
        }
      });
      ran.push(`${job.jobType}:${job.msgId}:${outcome}`);
    }
    return { ran };
  },
);

export const functions = [drainQueue];
