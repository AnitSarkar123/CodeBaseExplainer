import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sourceAtCommit } from "./source.ts";

const MIGRATION = path.join(
  import.meta.dirname,
  "../../supabase/migrations/20261212000000_retrieval.sql",
);

describe("retrieval migration", () => {
  const sql = readFileSync(MIGRATION, "utf8");

  it("enables member-scoped reads through an explicit policy", () => {
    assert.match(sql, /create policy "members read their organization's rows" on public\.retrieval_chunks/);
    assert.match(sql, /organization_id = /);
  });

  it("grants select to authenticated and write only to service_role", () => {
    assert.match(sql, /grant select on public\.retrieval_chunks to authenticated;/);
    assert.match(sql, /revoke all on public\.retrieval_chunks from anon, authenticated;/);
    assert.match(sql, /grant select, insert, delete on public\.retrieval_chunks to service_role;/);
  });

  it("has a tsvector search column and a GIN index over it", () => {
    assert.match(sql, /search tsvector/);
    assert.match(sql, /using gin \(search\)/);
  });

  it("never stores the chunk body", () => {
    const table = sql.slice(sql.indexOf("create table public.retrieval_chunks"), sql.indexOf("create unique index"));
    assert.doesNotMatch(table, /\bbody\b/);
  });

  it("builds the tsvector in the writer RPC, not a generated column", () => {
    assert.match(sql, /to_tsvector\('simple', c\.body\)/);
  });
});

describe("sourceAtCommit", () => {
  const repository = { owner: "example", name: "repo" };

  it("returns the text when the hash matches", async () => {
    const text = "export const value = 1;\n";
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(text).digest("hex");
    const source = await sourceAtCommit(repository, "abcdef1234", "src/a.ts", hash, async () => Buffer.from(text, "utf8"));
    assert.equal(source, text);
  });

  it("throws when the stored hash does not match the fetched source", async () => {
    await assert.rejects(
      sourceAtCommit(repository, "abcdef1234", "src/a.ts", "stale-hash", async () =>
        Buffer.from("export const changed = 2;\n", "utf8"),
      ),
      /hashes to|Source changed/,
    );
  });

  it("throws when the file is gone at that commit", async () => {
    await assert.rejects(
      sourceAtCommit(repository, "abcdef1234", "src/gone.ts", "any-hash", async () => null),
      /not found/,
    );
  });
});
