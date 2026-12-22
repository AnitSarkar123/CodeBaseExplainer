import assert from "node:assert/strict";
import test from "node:test";
import { parseGoSources, type GoSourceFile } from "./go.ts";

test("resolves imports within the module and active Go workspace", async () => {
  const files: GoSourceFile[] = [
    {
      path: "go.mod",
      content: "module example.com/acme/app\n\ngo 1.24\nrequire example.com/acme/lib v1.2.3\n",
    },
    { path: "go.work", content: "go 1.24\nuse (\n  .\n  ./libs/lib\n)\n" },
    { path: "libs/lib/go.mod", content: "module example.com/acme/lib\n\ngo 1.24\n" },
    { path: "cmd/app/main.go", content: 'package main\nimport "example.com/acme/app/internal/logic"\nfunc main() { logic.Run() }\n' },
    { path: "internal/logic/logic.go", content: "package logic\nfunc Run() {}\n" },
    { path: "libs/lib/pkg/lib.go", content: "package pkg\nfunc Use() {}\n" },
    { path: "libs/lib/pkg/more.go", content: "package pkg\nfunc Other() {}\n" },
  ];

  const result = await parseGoSources([
    ...files,
    {
      path: "cmd/app/other.go",
      content: 'package main\nimport "example.com/acme/lib/pkg"\nfunc use() { pkg.Use() }\n',
    },
  ]);

  assert.deepEqual(result.files, [
    "cmd/app/main.go",
    "cmd/app/other.go",
    "internal/logic/logic.go",
    "libs/lib/pkg/lib.go",
    "libs/lib/pkg/more.go",
  ]);
  assert.deepEqual(result.edges, [
    {
      source: "cmd/app/main.go",
      target: "internal/logic/logic.go",
      kind: "import",
      typeOnly: false,
      specifier: "example.com/acme/app/internal/logic",
      line: 2,
    },
  ]);
  assert.deepEqual(result.relationships, [
    {
      from: "cmd/app/other.go",
      to: "libs/lib/pkg",
      fromKind: "file",
      toKind: "file",
      kind: "import",
      status: "resolved",
      language: "go",
      location: { file: "cmd/app/other.go", line: 2, endLine: null },
      evidence: "example.com/acme/lib/pkg",
      filePath: "cmd/app/other.go",
      metadata: {},
    },
  ]);
  assert.equal(result.coverage.imports.internal, 2);
  assert.ok(result.packages.some((record) => record.path === "libs/lib/pkg" && record.name === "pkg"));
});

test("reports undeclared imports as unresolved and standard-library imports as external", async () => {
  const result = await parseGoSources([
    { path: "go.mod", content: "module example.com/acme/app\nrequire example.net/declared v1.0.0\n" },
    {
      path: "main.go",
      content: 'package main\nimport (\n "fmt"\n "example.net/declared/pkg"\n "example.net/missing/pkg"\n)\nfunc main() { fmt.Println("x") }\n',
    },
  ]);

  assert.equal(result.edges.length, 0);
  assert.deepEqual(result.externalReferences, [
    { from: "main.go", specifier: "fmt", line: 3, kind: "builtin" },
    { from: "main.go", specifier: "example.net/declared/pkg", line: 4, kind: "package" },
  ]);
  assert.deepEqual(result.unresolvedReferences, [
    {
      from: "main.go",
      specifier: "example.net/missing/pkg",
      status: "unresolved",
      reason: "Import did not match a source package, a declared dependency, or a recognized standard-library package.",
      location: { file: "main.go", line: 5, endLine: null },
    },
  ]);
  assert.equal(result.coverage.imports.external, 2);
  assert.equal(result.coverage.imports.unresolved, 1);
});

test("extracts declarations and syntax-only goroutine and channel evidence", async () => {
  const result = await parseGoSources([
    {
      path: "service.go",
      content: `package service
type Server struct{}
type Handler interface { Serve() }
type Stream <-chan int
func (s *Server) Serve() {
  go worker()
  ch <- 1
  <-ch
}
func worker() {}
`,
    },
    { path: "broken.go", content: "package broken\nfunc missing( {\n" },
  ]);

  assert.deepEqual(result.files, ["service.go"]);
  assert.deepEqual(result.skipped.map((file) => [file.path, file.reason]), [["broken.go", "syntax-error"]]);
  assert.deepEqual(
    result.symbols.map((symbol) => [symbol.name, symbol.kind, symbol.qualifiedName, symbol.location.line]),
    [
      ["Server", "class", "service.Server", 2],
      ["Handler", "interface", "service.Handler", 3],
      ["Serve", "method", "service.Handler.Serve", 3],
      ["Serve", "method", "service.Server.Serve", 5],
      ["worker", "function", "service.worker", 10],
    ],
  );
  assert.deepEqual(
    result.relationships.map((relationship) => relationship.evidence),
    ["channel type syntax", "goroutine launch syntax", "channel send syntax", "channel receive syntax"],
  );
  assert.ok(result.relationships.every((relationship) => relationship.to === null && relationship.status === "possible"));
  assert.deepEqual(result.coverage.imports, { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 });
});
