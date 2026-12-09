import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = new URL("../../supabase/migrations/20261209000000_queues.sql", import.meta.url);
const storageMigration = new URL("../../supabase/migrations/20261209000001_storage.sql", import.meta.url);

test("queue migration defines leases, retries, cancellation, dependencies and dead letters", async () => {
  const sql = await readFile(migration, "utf8");
  assert.match(sql, /create function public\.claim_next_job/);
  assert.match(sql, /create function public\.heartbeat_job/);
  assert.match(sql, /create function public\.checkpoint_job/);
  assert.match(sql, /create function public\.fail_job/);
  assert.match(sql, /create function public\.cancel_job/);
  assert.match(sql, /create function public\.dead_letter_job/);
  assert.match(sql, /create table public\.queue_job_dependencies/);
  assert.match(sql, /create function public\.recover_stale_jobs/);
});

test("storage migration keeps artifact buckets private", async () => {
  const sql = await readFile(storageMigration, "utf8");
  assert.match(sql, /values\s*\n\s*\('wiki', 'wiki', false/);
  assert.match(sql, /for select to authenticated/);
  assert.match(sql, /\(storage\.foldername\(name\)\)\[1\]/);
});
