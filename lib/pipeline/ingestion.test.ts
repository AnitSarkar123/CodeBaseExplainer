import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseRepositoryUrl } from "./github.ts";
import { selectFiles } from "../parser/index.ts";

test("repository URL parser remains commit-pinned and rejects non-GitHub hosts", () => {
  assert.deepEqual(parseRepositoryUrl("github.com/Owner/Repo.git"), { owner: "owner", name: "repo" });
  assert.throws(() => parseRepositoryUrl("https://gitlab.com/owner/repo"), /Only github\.com/);
});

test("walk reports languages, generated files and monorepo projects", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cartograph-ingestion-"));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "packages", "app"), { recursive: true });
    await mkdir(path.join(root, "dist"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "root", workspaces: ["packages/*"] }));
    await writeFile(path.join(root, "packages", "app", "package.json"), JSON.stringify({ name: "app" }));
    await writeFile(path.join(root, "src", "main.ts"), "export const main = 1;\n");
    await writeFile(path.join(root, "src", "main.js"), "export const main = 1;\n");
    await writeFile(path.join(root, "src", "main.go"), "package main\n");
    await writeFile(path.join(root, "src", "lib.rs"), "pub fn run() {}\n");
    await writeFile(path.join(root, "src", "Main.java"), "class Main {}\n");
    await writeFile(path.join(root, "src", "main.c"), "int main(void) { return 0; }\n");
    await writeFile(path.join(root, "src", "api.h"), "int call(void);\n");
    await writeFile(path.join(root, "src", "main.cpp"), "int main() { return 0; }\n");
    await writeFile(path.join(root, "src", "api.hpp"), "class Api {};\n");
    await writeFile(path.join(root, "dist", "bundle.min.js"), "export const bundle = 1;\n");

    const selection = selectFiles(root);
    assert.equal(selection.walk.ingestion.languages.TypeScript, 1);
    assert.equal(selection.walk.ingestion.languages.JavaScript, 2);
    assert.equal(selection.walk.ingestion.languages.Go, 1);
    assert.equal(selection.walk.ingestion.languages.Rust, 1);
    assert.equal(selection.walk.ingestion.languages.Java, 1);
    assert.equal(selection.walk.ingestion.languages.C, 2);
    assert.equal(selection.walk.ingestion.languages["C++"], 2);
    assert.equal(selection.walk.ingestion.generatedFiles, 1);
    assert.equal(selection.walk.ingestion.monorepo, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
