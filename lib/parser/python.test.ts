import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { parseRepository } from "./index.ts";
import { deserializeParseResult, serializeParseResult } from "./contract.ts";

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "cartograph-python-"));
  for (const [filePath, content] of Object.entries(files)) {
    const absolute = path.join(root, filePath);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return root;
}

test("Tree-sitter extracts Python imports, definitions, decorators, annotations and exports", async () => {
  const root = await fixture({
    "pkg/__init__.py": "",
    "pkg/base.py": "class Base:\n    pass\n",
    "pkg/models.py": [
      "from __future__ import annotations",
      "from .base import Base as Parent",
      "import os.path as osp",
      "import numpy as np",
      "__all__ = ['Child']",
      "class Child(Parent):",
      "    @classmethod",
      "    async def build(cls, values: list[int]) -> 'Child':",
      "        return cls()",
      "",
    ].join("\n"),
  });
  try {
    const result = await parseRepository(root);
    const models = result.symbols.filter((symbol) => symbol.file === "pkg/models.py");
    const child = models.find((symbol) => symbol.name === "Child");
    const build = models.find((symbol) => symbol.name === "build");

    assert.equal(child?.exported, true);
    assert.equal(build?.kind, "method");
    assert.equal(build?.qualifiedName, "pkg.models.Child.build");
    assert.deepEqual(build?.decorators, ["@classmethod"]);
    assert.deepEqual(build?.annotations, ["list[int]", "'Child'"]);
    assert.equal(result.coverage.imports.external.builtin, 2);
    assert.equal(result.coverage.imports.external.package, 1);
    assert.ok(result.analysis.relationships.some((relationship) =>
      relationship.kind === "inheritance"
      && relationship.status === "resolved"
      && relationship.evidence === "Parent"));
    assert.ok(result.analysis.relationships.some((relationship) =>
      relationship.kind === "export" && relationship.to === "pkg.models.Child"));

    const roundTrip = deserializeParseResult(serializeParseResult(result));
    assert.equal(roundTrip.symbols.find((symbol) => symbol.name === "Child")?.exported, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolves relative, circular, src-layout and namespace-package imports without guessing", async () => {
  const root = await fixture({
    "src/app/__init__.py": "",
    "src/app/pkg/__init__.py": "",
    "src/app/pkg/client.py": [
      "from .peer import Peer",
      "from ..shared import util",
      "import namespace_pkg.part as part",
      "import duplicate",
      "class Client(Peer):",
      "    pass",
      "",
    ].join("\n"),
    "src/app/pkg/peer.py": "from .client import Client\nclass Peer:\n    pass\n",
    "src/app/shared.py": "def util():\n    return 1\n",
    "src/namespace_pkg/part.py": "VALUE = 1\n",
    "duplicate.py": "VALUE = 'root'\n",
    "src/duplicate.py": "VALUE = 'src'\n",
    "unknown.py": "from missing_dependency import item\n",
  });
  try {
    const result = await parseRepository(root);
    const edges = new Set(result.edges.map((edge) => `${edge.source}->${edge.target}`));
    assert.ok(edges.has("src/app/pkg/client.py->src/app/pkg/peer.py"));
    assert.ok(edges.has("src/app/pkg/client.py->src/app/shared.py"));
    assert.ok(edges.has("src/app/pkg/client.py->src/namespace_pkg/part.py"));
    assert.ok(edges.has("src/app/pkg/peer.py->src/app/pkg/client.py"));
    assert.ok(result.analysis.relationships.some((relationship) =>
      relationship.status === "ambiguous" && relationship.evidence === "import duplicate"));
    assert.ok(result.analysis.unresolvedReferences.some((reference) =>
      reference.specifier === "missing_dependency" && reference.status === "unresolved"));
    assert.equal(result.coverage.imports.unresolvedByReason["python-module-not-found"], 1);
    assert.equal(result.coverage.ingestion.languages.Python, 9);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports namespace-package directories relative to the repository in nested projects", async () => {
  const root = await fixture({
    "services/api/pyproject.toml": '[project]\nname = "api"\n',
    "services/api/src/app.py": "import namespace_pkg\n",
    "services/api/src/namespace_pkg/module.py": "VALUE = 1\n",
  });
  try {
    const result = await parseRepository(root);
    assert.ok(result.analysis.relationships.some((relationship) =>
      relationship.from === "services/api/src/app.py"
      && relationship.to === "services/api/src/namespace_pkg"
      && relationship.kind === "import"
      && relationship.status === "resolved"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reads project configuration as data and extracts FastAPI, Flask and Django routes", async () => {
  const root = await fixture({
    "pyproject.toml": [
      "[project]",
      'name = "demo-app"',
      'dependencies = ["fastapi", "numpy", "scikit-learn"]',
      "[project.scripts]",
      'demo = "demo.cli:main"',
      "",
    ].join("\n"),
    "setup.cfg": [
      "[options]",
      "install_requires =",
      "    requests>=2",
      "[options.entry_points]",
      "console_scripts =",
      "    config-demo = demo.cli:main",
      "",
    ].join("\n"),
    "setup.py": [
      "raise RuntimeError('setup.py must not execute')",
      "setup(name='legacy-demo', install_requires=['torch>=2'],",
      "      entry_points={'console_scripts': ['legacy-demo=demo.cli:main']})",
      "",
    ].join("\n"),
    "app.py": [
      "from fastapi import APIRouter, FastAPI",
      "from flask import Flask",
      "from django.urls import path as url_path",
      "import numpy",
      "import sklearn",
      "app = FastAPI()",
      "router = APIRouter()",
      "flask_app = Flask(__name__)",
      "@app.get('/health')",
      "async def health():",
      "    return {'ok': True}",
      "@router.post('/items')",
      "def create_item():",
      "    pass",
      "@flask_app.route('/legacy', methods=['POST', 'GET'])",
      "def legacy():",
      "    pass",
      "@app.get(API_PREFIX)",
      "def dynamic_route():",
      "    pass",
      "urlpatterns = [url_path('admin/', health)]",
      "",
    ].join("\n"),
  });
  try {
    const result = await parseRepository(root);
    const project = result.pythonProjects.find((entry) => entry.path === ".");
    assert.equal(project?.name, "demo-app");
    assert.deepEqual(project?.entryPoints, [
      "config-demo=demo.cli:main",
      "demo=demo.cli:main",
      "legacy-demo=demo.cli:main",
    ]);
    assert.ok(project?.dependencies.includes("torch"));
    assert.deepEqual(project?.frameworks, [
      "Django", "FastAPI", "Flask", "NumPy", "PyTorch", "scikit-learn",
    ]);
    assert.ok(result.routes.some((route) => route.method === "GET" && route.pattern === "/health"));
    assert.ok(result.routes.some((route) => route.method === "POST" && route.pattern === "/items"));
    assert.ok(result.routes.some((route) => route.method === "POST" && route.pattern === "/legacy"));
    assert.ok(result.routes.some((route) => route.method === "ALL" && route.pattern === "/admin/"));
    assert.ok(result.coverage.routes.omitted.some((route) => route.reason.includes("not a literal string")));
    assert.equal(result.coverage.imports.external.package, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolves Python calls to the one definition they name, and says when it can't", async () => {
  const root = await fixture({
    "pkg/__init__.py": "",
    "pkg/util.py": "def helper():\n    return 1\n",
    "pkg/app.py": [
      "from .util import helper",
      "import os",
      "def run():",
      "    helper()",
      "    os.getcwd()",
      "    missing()",
      "    get().run()",
      "class Service:",
      "    def start(self):",
      "        run()",
      "",
    ].join("\n"),
  });
  try {
    const result = await parseRepository(root);
    const calls = result.analysis.relationships.filter((relationship) => relationship.kind === "call");
    const find = (from: string, evidence: string) =>
      calls.find((call) => call.from === from && call.evidence === evidence);

    assert.deepEqual(
      { to: find("pkg.app.run", "helper")?.to, status: find("pkg.app.run", "helper")?.status },
      { to: "pkg.util.helper", status: "resolved" },
    );
    assert.equal(find("pkg.app.run", "os.getcwd")?.status, "external");
    assert.equal(find("pkg.app.run", "missing")?.status, "unresolved");
    assert.equal(find("pkg.app.Service.start", "run")?.to, "pkg.app.run");
    // A call on an expression is decided at runtime, so it isn't recorded at all.
    assert.equal(find("pkg.app.run", "self.thing"), undefined);
    assert.equal(find("pkg.app.run", "get().run"), undefined);
    assert.ok(calls.every((call) => call.fromKind === "symbol" && call.toKind === "symbol"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolves self.method() to the class's own method and marks an inherited one possible", async () => {
  const root = await fixture({
    "pkg/__init__.py": "",
    "pkg/base.py": "class Base:\n    def shared(self):\n        return 1\n",
    "pkg/app.py": [
      "from .base import Base",
      "class Service(Base):",
      "    def own(self):",
      "        return 2",
      "    def start(self):",
      "        self.own()",
      "        self.shared()",
      "",
    ].join("\n"),
  });
  try {
    const result = await parseRepository(root);
    const calls = result.analysis.relationships.filter((relationship) => relationship.kind === "call");
    const own = calls.find((call) => call.evidence === "self.own");
    const shared = calls.find((call) => call.evidence === "self.shared");
    assert.deepEqual({ to: own?.to, status: own?.status }, { to: "pkg.app.Service.own", status: "resolved" });
    // Inherited, so which definition runs is decided at runtime: possible, not resolved.
    assert.deepEqual({ to: shared?.to, status: shared?.status }, { to: null, status: "possible" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
