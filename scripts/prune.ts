import { createClient } from "@supabase/supabase-js";

// Retention cleanup: removes finished queue history and old verification
// reports. Run with the service role key:
//   node --env-file=.env --experimental-strip-types scripts/prune.ts 30

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set");
const days = Number(process.argv[2] ?? "30");
const db = createClient(url, key);
const result = await db.rpc("prune_operational_data", { p_days: Number.isFinite(days) ? days : 30 });
if (result.error) {
  console.error("prune failed:", result.error.message);
  process.exit(1);
}
console.log(JSON.stringify(result.data));
