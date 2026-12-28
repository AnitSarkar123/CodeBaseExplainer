import assert from "node:assert/strict";
import test from "node:test";

import { buildGrounding, buildLessonEvidence, buildOutlineEvidence } from "./evidence.ts";
import type { CourseLesson, CourseLessonPlan } from "./schema.ts";
import { eligibleSubjects } from "./subjects.ts";
import { sceneGroundingIssues, validateCourseLesson, validateOutline } from "./validate.ts";
import type { Structure } from "../wiki/select.ts";

type Loaded = Structure & { organizationId: string; repository: { owner: string; name: string }; commitSha: string; projectId: string };

function structure(profile: "web" | "ml" | "scientific" | "systems"): Loaded {
  const base = { organizationId: "org", repository: { owner: "acme", name: profile }, commitSha: "abc1234", projectId: "p" };
  switch (profile) {
    case "web":
      return {
        ...base,
        projects: ["web"],
        files: [
          { path: "app/api/items/route.ts", fanIn: 0, fanOut: 2 },
          { path: "lib/db.ts", fanIn: 2, fanOut: 1 },
          { path: "lib/parse.ts", fanIn: 1, fanOut: 0 },
          { path: "src/server.ts", fanIn: 0, fanOut: 1 },
          { path: "tests/parse.test.ts", fanIn: 0, fanOut: 0 },
        ],
        edges: [
          { source: "app/api/items/route.ts", target: "lib/db.ts", kind: "import" },
          { source: "app/api/items/route.ts", target: "lib/parse.ts", kind: "import" },
          { source: "src/server.ts", target: "app/api/items/route.ts", kind: "import" },
          { source: "lib/db.ts", target: "lib/parse.ts", kind: "import" },
        ],
        routes: [{ file: "app/api/items/route.ts", method: "GET", pattern: "/items" }],
        symbols: [
          { name: "getItems", kind: "function", file: "app/api/items/route.ts", signature: "getItems(): Item[]" },
          { name: "query", kind: "function", file: "lib/db.ts", signature: "query(sql: string)" },
          { name: "parse", kind: "function", file: "lib/parse.ts", signature: "parse(text: string)" },
        ],
        calls: [{ caller: "getItems", callee: "query" }],
      };
    case "ml":
      return {
        ...base,
        projects: ["ml"],
        files: [
          { path: "model.py", fanIn: 1, fanOut: 0 },
          { path: "train.py", fanIn: 0, fanOut: 1 },
          { path: "tests/model_test.py", fanIn: 0, fanOut: 0 },
        ],
        edges: [{ source: "train.py", target: "model.py", kind: "import" }],
        routes: [],
        symbols: [
          { name: "Matrix", kind: "class", file: "model.py", signature: "class Matrix" },
          { name: "predict", kind: "function", file: "train.py", signature: "predict(x)" },
        ],
        calls: [{ caller: "predict", callee: "Matrix" }],
      };
    case "scientific":
      return {
        ...base,
        projects: ["scientific"],
        files: [
          { path: "solver.py", fanIn: 0, fanOut: 1 },
          { path: "linalg/matrix.py", fanIn: 1, fanOut: 0 },
          { path: "numerics/integrate.py", fanIn: 0, fanOut: 0 },
        ],
        edges: [{ source: "solver.py", target: "linalg/matrix.py", kind: "import" }],
        routes: [],
        symbols: [
          { name: "solve", kind: "function", file: "solver.py", signature: "solve(A, b)" },
          { name: "Matrix", kind: "class", file: "linalg/matrix.py", signature: "class Matrix" },
        ],
        calls: [],
      };
    case "systems":
      return {
        ...base,
        projects: ["systems"],
        files: [
          { path: "src/main.rs", fanIn: 0, fanOut: 1 },
          { path: "src/thread_pool.rs", fanIn: 1, fanOut: 0 },
          { path: "src/error.rs", fanIn: 1, fanOut: 0 },
        ],
        edges: [
          { source: "src/main.rs", target: "src/thread_pool.rs", kind: "import" },
          { source: "src/thread_pool.rs", target: "src/error.rs", kind: "import" },
        ],
        routes: [],
        symbols: [
          { name: "ThreadPool", kind: "struct", file: "src/thread_pool.rs", signature: "struct ThreadPool" },
          { name: "Error", kind: "struct", file: "src/error.rs", signature: "struct Error" },
        ],
        calls: [],
      };
  }
}

function plan(id: string, subject: CourseLessonPlan["subject"], files: string[], prerequisites: string[] = []): CourseLessonPlan {
  return {
    id,
    title: `Lesson ${id}`,
    subject,
    summary: "A lesson.",
    difficulty: "introductory",
    scope: { dirs: [], files, symbols: [] },
    prerequisites,
  };
}

function validLesson(planEntry: CourseLessonPlan, file: string): CourseLesson {
  return {
    version: 1,
    id: planEntry.id,
    title: "How the API reads items",
    subject: planEntry.subject,
    difficulty: "introductory",
    summary: "Trace one request from model to database.",
    objectives: ["Explain the flow", "Name the files involved"],
    prerequisites: ["HTTP basics"],
    introduction: "A request arrives and the handler asks the database for rows.",
    technical: "The route calls query() which runs SQL.",
    claims: [{ text: "The route file imports lib/db.ts", basis: "static" }],
    misconceptions: [{ misconception: "The API caches results", correction: "There is no cache in the stored graph." }],
    review: [{ question: "Which file runs the SQL?", answer: "lib/db.ts" }],
    exercises: [{ question: "Which module owns query()?", options: ["lib/db.ts", "lib/parse.ts"], correct: 0, explanation: "query is declared in lib/db.ts" }],
    sources: [{ path: file, symbol: "query" }],
    scene: {
      version: 1,
      id: planEntry.id,
      title: "How the API reads items",
      module: "API lifecycle",
      summary: "The request path.",
      groups: [],
      nodes: [
        { id: "api", label: "Route", component: "api", paths: ["app/api/items/route.ts"] },
        { id: "db", label: "Database", component: "database", paths: ["lib/db.ts"] },
        { id: "parse", label: "Parser", component: "function", paths: ["lib/parse.ts"] },
      ],
      edges: [
        { id: "api-db", from: "api", to: "db", label: "query", basis: "static" },
        { id: "api-parse", from: "api", to: "parse", label: "parse", basis: "static" },
      ],
      steps: [
        {
          id: "s1",
          title: "A request arrives",
          body: "The route receives the request.",
          actions: [{ kind: "highlight", at: 0, nodes: ["api"] }, { kind: "source", at: 0, path: "app/api/items/route.ts", lines: [1, 2] }],
          source: { path: "app/api/items/route.ts", lines: [1, 2] },
        },
        {
          id: "s2",
          title: "The handler queries",
          body: "The route calls the database helper.",
          actions: [{ kind: "flow", at: 0, duration: 1, edges: ["api-db"], packets: 1 }],
        },
        {
          id: "s3",
          title: "Rows return",
          body: "The rows come back and are serialised.",
          actions: [{ kind: "highlight", at: 0, nodes: ["db"] }],
        },
      ],
    },
  };
}

const web = structure("web");
const webGrounding = buildGrounding(web);

test("subject eligibility follows the stored structure for each repo archetype", () => {
  const webSubjects = eligibleSubjects(web);
  assert.ok(webSubjects.includes("api-lifecycle"));
  assert.ok(webSubjects.includes("database"));
  assert.ok(webSubjects.includes("testing"));

  const mlSubjects = eligibleSubjects(structure("ml"));
  assert.ok(mlSubjects.includes("ml-pipelines"));
  assert.ok(mlSubjects.includes("math"));
  assert.ok(!mlSubjects.includes("api-lifecycle"));

  const scienceSubjects = eligibleSubjects(structure("scientific"));
  assert.ok(scienceSubjects.includes("math"));
  assert.ok(!scienceSubjects.includes("api-lifecycle"));

  const systemsSubjects = eligibleSubjects(structure("systems"));
  assert.ok(systemsSubjects.includes("concurrency"));
  assert.ok(systemsSubjects.includes("error-handling"));
  assert.ok(systemsSubjects.includes("initialization"));
});

test("outline validation grounds scopes and prunes lessons that do not resolve", () => {
  const outline = {
    version: 1,
    title: "Reading items",
    summary: "One route, one query.",
    technologies: ["TypeScript"],
    modules: [
      {
        id: "m1",
        title: "Orientation",
        summary: "Start here.",
        lessons: [
          plan("intro", "introduction", ["app/api/items/route.ts"]),
          { ...plan("bad", "introduction", ["missing/file.ts"]) },
          { ...plan("ghost", "architecture", ["lib/db.ts"], ["bad"]) },
        ],
      },
    ],
  };
  const result = validateOutline(outline, webGrounding);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const ids = result.outline.modules.flatMap((m) => m.lessons.map((l) => l.id));
  assert.deepEqual(ids, ["intro", "ghost"]);
  assert.equal(result.dropped.length, 1, "the bad-scope lesson is reported as dropped");
  const ghost = result.outline.modules[0].lessons.find((lesson) => lesson.id === "ghost");
  assert.deepEqual(ghost?.prerequisites, [], "prerequisites pointing at dropped lessons are removed");
});

test("outline validation rejects structural errors and cleans prerequisites", () => {
  const bad = {
    version: 1,
    title: "x",
    summary: "y",
    technologies: [],
    modules: [{ id: "m1", title: "M", summary: "S", lessons: [{ ...plan("a", "introduction", ["lib/db.ts"]), subject: "cooking" }] }],
  };
  const failed = validateOutline(bad, webGrounding);
  assert.equal(failed.ok, false);
  assert.ok(!failed.ok && failed.errors.some((error) => error.path.includes(".subject")));

  const withMissingPrereq = {
    version: 1,
    title: "x",
    summary: "y",
    technologies: [],
    modules: [
      {
        id: "m1",
        title: "M",
        summary: "S",
        lessons: [plan("a", "introduction", ["lib/db.ts"], ["nope"]), plan("b", "files", ["lib/parse.ts"], ["a"])],
      },
    ],
  };
  const cleaned = validateOutline(withMissingPrereq, webGrounding);
  assert.equal(cleaned.ok, true);
  if (!cleaned.ok) return;
  assert.deepEqual(cleaned.outline.modules[0].lessons[0].prerequisites, []);
  assert.deepEqual(cleaned.outline.modules[0].lessons[1].prerequisites, ["a"]);
});

test("a complete lesson validates and rejects ungrounded sources and edges", () => {
  const lesson = validLesson(plan("reading-items", "api-lifecycle", ["lib/db.ts"]), "lib/db.ts");
  const ok = validateCourseLesson(lesson, "reading-items", webGrounding);
  assert.equal(ok.ok, true, ok.ok ? "" : JSON.stringify(ok.errors));

  const inventedSource = structuredClone(lesson);
  inventedSource.sources = [{ path: "does/not/exist.ts" }];
  const sourceResult = validateCourseLesson(inventedSource, "reading-items", webGrounding);
  assert.equal(sourceResult.ok, false);
  assert.ok(!sourceResult.ok && sourceResult.errors.some((error) => error.path.includes("sources")));

  const inventedSymbol = structuredClone(lesson);
  inventedSymbol.sources = [{ path: "lib/db.ts", symbol: "doesNotExist" }];
  assert.equal(validateCourseLesson(inventedSymbol, "reading-items", webGrounding).ok, false);

  const inventedEdge = structuredClone(lesson);
  inventedEdge.scene.edges = [
    { id: "db-api", from: "db", to: "api", basis: "static" },
    { id: "api-parse", from: "api", to: "parse", basis: "static" },
  ];
  inventedEdge.scene.steps[1].actions = [{ kind: "flow", at: 0, duration: 1, edges: ["db-api"], packets: 1 }];
  const edgeResult = validateCourseLesson(inventedEdge, "reading-items", webGrounding);
  assert.equal(edgeResult.ok, false);
  assert.ok(!edgeResult.ok && edgeResult.errors.some((error) => error.message.includes("no parsed import")));

  const labelledEdge = structuredClone(inventedEdge);
  labelledEdge.scene.edges[0] = { id: "db-api", from: "db", to: "api", basis: "runtime" };
  assert.equal(validateCourseLesson(labelledEdge, "reading-items", webGrounding).ok, true);

  const inventedNodePath = structuredClone(lesson);
  inventedNodePath.scene.nodes[0].paths = ["ghost.ts"];
  const nodeResult = validateCourseLesson(inventedNodePath, "reading-items", webGrounding);
  assert.equal(nodeResult.ok, false);
});

test("scene grounding reports unknown paths, unlabelled static edges and bad source lines", () => {
  const lesson = validLesson(plan("x", "api-lifecycle", ["lib/db.ts"]), "lib/db.ts");
  const scene = structuredClone(lesson.scene);
  scene.nodes[0].paths = ["ghost.ts"];
  scene.edges = [{ id: "e", from: "api", to: "db", basis: "static" }];
  scene.steps[0].source = { path: "ghost.ts", lines: [1, 2] };
  const issues = sceneGroundingIssues(scene, webGrounding);
  assert.ok(issues.some((issue) => issue.message.includes("unknown file")));
  assert.ok(issues.some((issue) => issue.message.includes("no parsed import")));
});

test("evidence bundles stay scoped to the lesson's files and carry eligible subjects", () => {
  const outlineEvidence = buildOutlineEvidence(web, [{ path: "root:overview", title: "Overview", excerpt: "The service reads items." }]);
  assert.ok(outlineEvidence.eligibleSubjects.includes("api-lifecycle"));
  assert.ok(outlineEvidence.wiki.length === 1);

  const evidence = buildLessonEvidence(web, plan("reading-items", "api-lifecycle", ["lib/db.ts", "app/api/items/route.ts"]), []);
  const paths = evidence.files.map((file) => file.path);
  assert.ok(paths.includes("lib/db.ts"));
  assert.ok(!paths.includes("tests/parse.test.ts"), "unscoped files stay out of the bundle");
  assert.ok(evidence.imports.some((edge) => edge.from === "app/api/items/route.ts" && edge.to === "lib/db.ts"));
});