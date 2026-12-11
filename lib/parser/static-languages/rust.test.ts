import assert from "node:assert/strict";
import test from "node:test";
import { analyzeRust } from "./rust.ts";

test("resolves declared modules, Cargo dependencies, trait implementations, and macro evidence", async () => {
  const result = await analyzeRust([
    {
      path: "Cargo.toml",
      content: [
        "[package]",
        'name = "sample-app"',
        'version = "0.1.0"',
        "[dependencies]",
        'serde = "1"',
      ].join("\n"),
    },
    {
      path: "src/lib.rs",
      content: [
        "mod util;",
        "use crate::util::run;",
        "use std::fmt::Debug;",
        "use serde::Serialize;",
        "pub trait Engine { fn execute(&self); }",
        "pub struct App;",
        "impl Engine for App { fn execute(&self) { run(); } }",
        "pub enum State { Ready }",
        "fn main() { println!(\"hello\"); }",
      ].join("\n"),
    },
    { path: "src/util.rs", content: "pub fn run() {}\n" },
  ]);

  assert.deepEqual(result.edges.map(({ source, target }) => ({ source, target })), [
    { source: "src/lib.rs", target: "src/util.rs" },
  ]);
  assert.equal(result.coverage.imports.seen, 4);
  assert.equal(result.coverage.imports.internal, 2);
  assert.equal(result.coverage.external.builtin, 1);
  assert.equal(result.coverage.external.package, 1);
  assert.ok(result.symbols.some((symbol) => symbol.name === "Engine" && symbol.kind === "trait"));
  assert.ok(result.symbols.some((symbol) => symbol.name === "State" && symbol.kind === "enum"));
  assert.ok(result.symbols.some((symbol) => symbol.name === "execute" && symbol.kind === "method"));
  assert.ok(result.relationships.some((relationship) =>
    relationship.from === "App" &&
    relationship.to === "Engine" &&
    relationship.status === "resolved",
  ));
  assert.ok(result.relationships.some((relationship) =>
    relationship.evidence === "println" && relationship.status === "possible",
  ));
  assert.deepEqual(result.packages, [{
    path: ".",
    language: "rust",
    name: "sample-app",
    frameworks: [],
    entryPoints: [],
  }]);
});

test("keeps ambiguous and undeclared Rust module references unresolved", async () => {
  const result = await analyzeRust([
    { path: "src/lib.rs", content: "mod util;\nuse crate::util::run;\n" },
    { path: "src/util.rs", content: "pub fn run() {}\n" },
    { path: "src/util/mod.rs", content: "pub fn run() {}\n" },
    { path: "src/missing.rs", content: "use crate::unknown::Thing;\n" },
  ]);

  assert.ok(result.unresolvedReferences.some((reference) =>
    reference.specifier === "util" && reference.status === "ambiguous",
  ));
  assert.ok(result.unresolvedReferences.some((reference) =>
    reference.specifier === "crate::util::run" && reference.status === "ambiguous",
  ));
  assert.ok(result.unresolvedReferences.some((reference) =>
    reference.specifier === "crate::unknown::Thing" && reference.status === "possible",
  ));
  assert.equal(result.coverage.imports.seen, 3);
  assert.equal(result.coverage.imports.unresolved, 3);
});

test("resolves path dependencies between Cargo workspace crates", async () => {
  const result = await analyzeRust([
    {
      path: "Cargo.toml",
      content: '[workspace]\nmembers = ["crates/app", "crates/util"]\n[workspace.dependencies]\nutil-crate = { path = "crates/util" }\n',
    },
    {
      path: "crates/app/Cargo.toml",
      content: '[package]\nname = "app"\n[dependencies]\nutil-crate = { workspace = true }\n',
    },
    { path: "crates/app/src/lib.rs", content: "use util_crate::run;\n" },
    { path: "crates/util/Cargo.toml", content: '[package]\nname = "util-crate"\n' },
    { path: "crates/util/src/lib.rs", content: "pub fn run() {}\n" },
  ]);

  assert.deepEqual(result.edges, [{
    source: "crates/app/src/lib.rs",
    target: "crates/util/src/lib.rs",
    kind: "import",
    typeOnly: false,
    specifier: "util_crate::run",
    line: 1,
  }]);
  assert.equal(result.coverage.imports.internal, 1);
  assert.equal(result.coverage.imports.external, 0);
  assert.deepEqual(result.packages.map((pkg) => pkg.path), ["crates/app", "crates/util"]);
});

test("resolves self-relative imports inside inline Rust modules", async () => {
  const result = await analyzeRust([
    {
      path: "src/lib.rs",
      content: "mod inline { use self::nested::run; mod nested; }\n",
    },
    { path: "src/inline/nested.rs", content: "pub fn run() {}\n" },
  ]);

  assert.ok(result.edges.some((edge) =>
    edge.source === "src/lib.rs" &&
    edge.target === "src/inline/nested.rs" &&
    edge.specifier === "self::nested::run",
  ));
});

test("resolves statically declared Rust path attributes", async () => {
  const result = await analyzeRust([
    { path: "src/lib.rs", content: '#[path = "alternate.rs"]\nmod renamed;\nuse crate::renamed::run;\n' },
    { path: "src/alternate.rs", content: "pub fn run() {}\n" },
  ]);

  assert.ok(result.edges.some((edge) =>
    edge.source === "src/lib.rs" &&
    edge.target === "src/alternate.rs" &&
    edge.specifier === "crate::renamed::run",
  ));
});
