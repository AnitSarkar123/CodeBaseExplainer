import { serve } from "inngest/next";

import { inngest } from "@/lib/inngest/client";
import { functions } from "@/lib/inngest/functions";

// Inngest endpoint. The cron function claims jobs from the Postgres queue and
// runs them, so a deployment does not need a long-lived worker process.

export const runtime = "nodejs";
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({ client: inngest, functions });
