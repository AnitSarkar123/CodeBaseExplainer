import { readEnvTrimmed } from "../../../lib/ai/env.ts";

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void;
};

/**
 * Internal Edge entry point.
 *
 * This function deliberately performs no work and starts no background loop.
 * Heavy parsing is handled by the bounded Next.js pipeline or the optional
 * standalone Node worker. I/O handlers can be added as separate, small
 * request-scoped modules once their database schemas exist.
 */
Deno.serve(async (req) => {
  if (req.method === "GET") {
    return new Response(JSON.stringify({ status: "idle", accepted: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const secret = readEnvTrimmed("WORKER_SECRET");
  if (!secret || req.headers.get("x-worker-secret") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  return new Response(
    JSON.stringify({
      status: "unconfigured",
      accepted: false,
      reason: "No Edge task handlers are enabled; use the bounded pipeline or standalone worker.",
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );
});