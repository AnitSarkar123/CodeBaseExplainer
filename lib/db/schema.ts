import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

// Applies the app's schema to a Neon database: the Supabase shims (neon/setup.sql),
// the migrations, the default grants and the bookkeeping table. Used by the
// setup script and when a learner connects their own database.

const SKIP = new Set(["20260928174534_progress_channel.sql", "20261209000002_cron.sql"]);

export async function applyNeonSchema(url: string, log: (line: string) => void = () => undefined): Promise<{ tables: number; failed: string | null }> {
  const root = process.cwd();
  const pool = new Pool({ connectionString: url, ssl: /localhost|127\.0\.0\.1|sslmode=disable/.test(url) ? false : { rejectUnauthorized: false }, max: 1 });
  const client = await pool.connect();
  try {
    // A Supabase database already owns the auth/storage/pgmq objects the Neon
    // shims replace; there the migrations run as written and the shims are skipped.
    // Supabase always has auth.users; the Neon shim only defines auth.jwt(),
    // so auth.jwt() alone would misread a shimmed Neon database as Supabase.
    const supabase = await client.query(
      "select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'auth' and c.relname = 'users'",
    );
    const isSupabase = supabase.rows.length > 0;
    log(isSupabase ? "target looks like Supabase: using its own auth/storage/pgmq" : "target is plain Postgres: installing Neon shims");
    if (!isSupabase) await client.query(await readFile(path.join(root, "neon", "setup.sql"), "utf8"));
    await client.query("create table if not exists public.neon_migrations (name text primary key, applied_at timestamptz not null default now())");
    await client.query("alter table public.neon_migrations enable row level security");
    const dir = path.join(root, "supabase", "migrations");
    const files = (await readdir(dir)).filter((file) => file.endsWith(".sql")).sort();
    const done = new Set((await client.query<{ name: string }>("select name from public.neon_migrations")).rows.map((row) => row.name));
    for (const file of files) {
      if (done.has(file)) continue;
      if (SKIP.has(file)) {
        await client.query("insert into public.neon_migrations(name) values ($1) on conflict do nothing", [file]);
        continue;
      }
      let sql = await readFile(path.join(dir, file), "utf8");
      if (!isSupabase) sql = sql.replace(/create extension if not exists (pgmq|pg_cron|pg_net|pgvector);?/gi, "-- extension replaced by the Neon shim");
      try {
        await client.query("begin");
        await client.query(sql);
        await client.query("insert into public.neon_migrations(name) values ($1)", [file]);
        await client.query("commit");
        log(`applied ${file}`);
      } catch (error) {
        await client.query("rollback");
        const message = error instanceof Error ? error.message : String(error);
        log(`FAILED ${file}: ${message}`);
        return { tables: 0, failed: `${file}: ${message}` };
      }
    }
    if (!isSupabase) await client.query(await readFile(path.join(root, "neon", "grants.sql"), "utf8"));
    const count = await client.query<{ count: string }>("select count(*) from information_schema.tables where table_schema = 'public'");
    return { tables: Number(count.rows[0]?.count ?? 0), failed: null };
  } finally {
    client.release();
    await pool.end();
  }
}
