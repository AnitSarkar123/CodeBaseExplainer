import assert from "node:assert/strict";
import test from "node:test";
import { analyzeJava } from "./java.ts";

test("resolves package imports and records class inheritance and implementations", async () => {
  const result = await analyzeJava([
    {
      path: "pom.xml",
      content: `<project><modelVersion>4.0.0</modelVersion><artifactId>sample-app</artifactId>
        <dependencies><dependency><groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter</artifactId></dependency></dependencies></project>`,
    },
    {
      path: "src/main/java/lib/Base.java",
      content: "package lib;\npublic class Base { }\n",
    },
    {
      path: "src/main/java/lib/Contract.java",
      content: "package lib;\npublic interface Contract { void run(); }\n",
    },
    {
      path: "src/main/java/lib/Status.java",
      content: "package lib;\npublic enum Status { READY }\n",
    },
    {
      path: "src/main/java/app/Worker.java",
      content: `package app;
import lib.Base;
import lib.Contract;
import org.springframework.stereotype.Service;
@Service
public class Worker extends Base implements Contract {
  public void run() { }
}`,
    },
  ]);

  assert.deepEqual(result.files, [
    "src/main/java/app/Worker.java",
    "src/main/java/lib/Base.java",
    "src/main/java/lib/Contract.java",
    "src/main/java/lib/Status.java",
  ]);
  assert.equal(result.coverage.imports.seen, 3);
  assert.equal(result.coverage.imports.internal, 2);
  assert.equal(result.coverage.imports.external, 1);
  assert.deepEqual(result.coverage.external, { package: 1, builtin: 0, "outside-root": 0 });
  assert.deepEqual(result.externalReferences, [
    {
      from: "src/main/java/app/Worker.java",
      specifier: "org.springframework.stereotype.Service",
      line: 4,
      kind: "package",
    },
  ]);
  assert.deepEqual(
    result.edges.map(({ source, target, specifier }) => ({ source, target, specifier })),
    [
      { source: "src/main/java/app/Worker.java", target: "src/main/java/lib/Base.java", specifier: "lib.Base" },
      { source: "src/main/java/app/Worker.java", target: "src/main/java/lib/Contract.java", specifier: "lib.Contract" },
    ],
  );
  assert.deepEqual(result.relationships.map(({ kind, from, to, status }) => ({ kind, from, to, status })), [
    { kind: "inheritance", from: "app.Worker", to: "lib.Base", status: "resolved" },
    { kind: "inheritance", from: "app.Worker", to: "lib.Contract", status: "resolved" },
  ]);
  assert.ok(result.relationships.every((relationship) => relationship.kind !== "import"));
  const run = result.symbols.find((symbol) => symbol.qualifiedName === "app.Worker.run");
  assert.equal(result.symbols.find((symbol) => symbol.qualifiedName === "lib.Status")?.kind, "enum");
  assert.deepEqual(run?.location, {
    file: "src/main/java/app/Worker.java",
    line: 7,
    endLine: 7,
  });
  assert.deepEqual(result.packages, [
    {
      path: ".",
      language: "java",
      name: "sample-app",
      frameworks: ["spring"],
      entryPoints: [],
    },
  ]);
});

test("keeps unresolved inheritance evidence without guessing a target", async () => {
  const result = await analyzeJava([
    {
      path: "module/src/main/java/app/Unknowns.java",
      content: "package app;\nclass Unknowns extends MissingBase implements MissingContract { }\n",
    },
  ]);

  assert.deepEqual(
    result.relationships.map(({ from, to, status }) => ({ from, to, status })),
    [
      { from: "app.Unknowns", to: null, status: "unresolved" },
      { from: "app.Unknowns", to: null, status: "unresolved" },
    ],
  );
  assert.deepEqual(
    result.unresolvedReferences.map(({ specifier, status }) => ({ specifier, status })),
    [
      { specifier: "MissingBase", status: "possible" },
      { specifier: "MissingContract", status: "possible" },
    ],
  );
  assert.deepEqual(result.coverage.unresolvedByReason, { "language-module-not-found": 2 });
  assert.equal(result.packages[0]?.path, "module");
});

test("classifies Java platform and external imports independently", async () => {
  const result = await analyzeJava([
    {
      path: "src/main/java/example/UsesPlatform.java",
      content: `package example;
import java.util.List;
import vendor.api.Client;
class UsesPlatform { List<String> values; }`,
    },
  ]);

  assert.equal(result.coverage.imports.seen, 2);
  assert.equal(result.coverage.imports.external, 2);
  assert.deepEqual(result.coverage.external, { package: 1, builtin: 1, "outside-root": 0 });
  assert.deepEqual(result.edges, []);
});

test("reads Gradle project name and Spring dependency metadata statically", async () => {
  const result = await analyzeJava([
    {
      path: "service/settings.gradle",
      content: "rootProject.name = 'service-app'\n",
    },
    {
      path: "service/build.gradle",
      content: "dependencies { implementation 'org.springframework.boot:spring-boot-starter-web:3.0' }\n",
    },
    {
      path: "service/src/main/java/app/App.java",
      content: "package app;\nclass App { }\n",
    },
  ]);

  assert.deepEqual(result.packages, [
    {
      path: "service",
      language: "java",
      name: "service-app",
      frameworks: ["spring"],
      entryPoints: [],
    },
  ]);
});

test("resolves package wildcard imports to exact source directories without file edges", async () => {
  const result = await analyzeJava([
    {
      path: "module/src/main/java/lib/LibraryType.java",
      content: "package lib;\npublic class LibraryType { }\n",
    },
    {
      path: "module/src/main/java/app/UsesLibrary.java",
      content: "package app;\nimport lib.*;\nclass UsesLibrary { }\n",
    },
  ]);

  assert.deepEqual(result.edges, []);
  assert.equal(result.coverage.imports.internal, 1);
  assert.deepEqual(result.relationships, [
    {
      from: "module/src/main/java/app/UsesLibrary.java",
      to: "module/src/main/java/lib",
      fromKind: "file",
      toKind: "file",
      kind: "import",
      status: "resolved",
      language: "java",
      location: {
        file: "module/src/main/java/app/UsesLibrary.java",
        line: 2,
        endLine: null,
      },
      evidence: "lib.*",
      filePath: "module/src/main/java/app/UsesLibrary.java",
      metadata: {},
    },
  ]);
});

test("reports malformed Maven metadata instead of silently omitting project details", async () => {
  await assert.rejects(
    analyzeJava([
      { path: "pom.xml", content: "<project><artifactId>broken</project>" },
      { path: "src/main/java/App.java", content: "class App { }\n" },
    ]),
    /Unable to parse Maven metadata in pom\.xml/,
  );
});
