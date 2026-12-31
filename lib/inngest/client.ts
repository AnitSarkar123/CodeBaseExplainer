import { Inngest } from "inngest";

// Inngest runs the queue workers without a long-lived process: a cron function
// claims jobs from the Postgres queue and runs them inside an Inngest step
// (Vercel Hobby's 300 s limit applies per step).

export const inngest = new Inngest({ id: "cartograph" });
