import path from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import type { CandidateFile } from "./walk.ts";
import { createPythonParser } from "./python-tree-sitter.ts";
import { readPythonProjects, type PythonProjectConfig } from "./python-projects.ts";
import {
  analyzePythonFrameworks,
  type PythonFrameworkInput,
  type PythonImportBinding,
} from "./python-frameworks.ts";
import type {
  Edge,
  PythonProject,
  PythonSymbol,
  Relationship,
  RelationshipStatus,
  Route,
  UnresolvedReason,
  WithheldRoutes,
} from "./types.ts";

export type PythonImport = {
  specifier: string;
  line: number;
  kind: "import" | "from-import" | "dynamic-import";
  typeOnly: boolean;
  aliases: string[];
  module: string;
  name: string | null;
  alias: string | null;
  statement: string;
  moduleLevel: boolean;
};

type PythonResolution =
  | { status: "internal"; target: string }
  | { status: "external"; external: "builtin" | "package" }
  | { status: "unresolved"; reason: UnresolvedReason; detail: string };

export type PythonParseResult = {
  edges: Edge[];
  relationships: Relationship[];
  routes: Route[];
  omittedRoutes: { file: string; line: number; reason: string }[];
  withheldRoutes: WithheldRoutes[];
  symbols: PythonSymbol[];
  projects: PythonProject[];
  coverage: {
    seen: number;
    internal: number;
    external: number;
    package: number;
    builtin: number;
    unresolved: number;
    unresolvedByReason: Record<string, number>;
    unresolvedReferences: {
      from: string;
      specifier: string;
      line: number;
      reason: UnresolvedReason;
      status: "ambiguous" | "unresolved";
      detail: string;
    }[];
    externalReferences: {
      from: string;
      specifier: string;
      line: number;
      kind: "builtin" | "package";
    }[];
  };
};

type ParsedPythonFile = {
  candidate: CandidateFile;
  project: PythonProjectConfig;
  moduleName: string;
  imports: PythonImport[];
  symbols: PythonSymbol[];
  definedNames: Set<string>;
  exportedNames: Set<string>;
  hasExplicitExports: boolean;
  bindings: Map<string, { module: string; name: string | null }>;
  calls: PythonCall[];
  frameworks: string[];
  routes: Route[];
  omittedRoutes: { file: string; line: number; reason: string }[];
};

type ModuleTarget = {
  path: string;
  candidate: CandidateFile | null;
  kind: "module" | "package" | "namespace";
};

type PythonModuleIndex = {
  modules: Map<string, Map<string, ModuleTarget[]>>;
  packageDirectories: Map<string, Map<string, string[]>>;
  files: Map<string, ParsedPythonFile>;
};

const STDLIB = new Set([
  "__future__", "_thread", "abc", "argparse", "array", "ast", "asyncio", "atexit",
  "base64", "bdb", "binascii", "bisect", "builtins", "bz2", "calendar", "cmath",
  "cmd", "code", "codecs", "collections", "colorsys", "compileall", "concurrent",
  "configparser", "contextlib", "contextvars", "copy", "copyreg", "csv", "ctypes",
  "curses", "dataclasses", "datetime", "decimal", "difflib", "dis", "email",
  "encodings", "enum", "errno", "faulthandler", "filecmp", "fileinput", "fnmatch",
  "fractions", "ftplib", "functools", "gc", "getopt", "getpass", "gettext", "glob",
  "graphlib", "gzip", "hashlib", "heapq", "hmac", "html", "http", "imaplib",
  "importlib", "inspect", "io", "ipaddress", "itertools", "json", "keyword",
  "linecache", "locale", "logging", "lzma", "mailbox", "math", "mimetypes",
  "mmap", "modulefinder", "multiprocessing", "netrc", "numbers", "operator",
  "optparse", "os", "pathlib", "pdb", "pickle", "pickletools", "pkgutil", "platform",
  "plistlib", "poplib", "posixpath", "pprint", "profile", "pstats", "pty", "pwd",
  "queue", "quopri", "random", "re", "readline", "reprlib", "resource", "rlcompleter",
  "runpy", "sched", "secrets", "select", "selectors", "shelve", "shlex", "shutil",
  "signal", "site", "smtplib", "socket", "socketserver", "sqlite3", "ssl", "stat",
  "statistics", "string", "stringprep", "struct", "subprocess", "sys", "sysconfig",
  "syslog", "tabnanny", "tarfile", "tempfile", "textwrap", "threading", "time",
  "timeit", "tkinter", "token", "tokenize", "trace", "traceback", "tracemalloc",
  "tty", "turtle", "types", "typing", "unicodedata", "unittest", "urllib", "uuid",
  "venv", "warnings", "weakref", "webbrowser", "xml", "xmlrpc", "zipapp", "zipfile",
  "zipimport", "zlib",
]);

const KNOWN_EXTERNAL = new Set([
  "aiohttp", "alembic", "anyio", "attrs", "beautifulsoup4", "boto3", "celery",
  "click", "colorama", "coverage", "cryptography", "dask", "fastapi", "flask",
  "google", "grpc", "h5py", "httpx", "jinja2", "joblib", "keras", "lightgbm",
  "lxml", "matplotlib", "networkx", "nltk", "numpy", "opencv-python", "pandas",
  "pillow", "plotly", "psycopg", "psycopg2", "pydantic", "pytest", "python-dateutil",
  "pyyaml", "redis", "requests", "scikit-learn", "scipy", "seaborn", "sqlalchemy",
  "starlette", "sympy", "tensorboard", "tensorflow", "torch", "tqdm", "transformers",
  "typing-extensions", "urllib3", "uvicorn", "xgboost",
]);

const IMPORT_DISTRIBUTIONS: Readonly<Record<string, string>> = {
  bs4: "beautifulsoup4",
  cv2: "opencv-python",
  dateutil: "python-dateutil",
  PIL: "pillow",
  psycopg2: "psycopg2",
  sklearn: "scikit-learn",
  yaml: "pyyaml",
};

const BUILTIN_BASES = new Set([
  "object", "BaseException", "Exception", "ArithmeticError", "AssertionError",
  "AttributeError", "EOFError", "ImportError", "LookupError", "MemoryError",
  "NameError", "OSError", "RuntimeError", "StopIteration", "SyntaxError",
  "SystemError", "TypeError", "ValueError", "Warning",
]);

export function isPythonFile(filePath: string): boolean {
  return filePath.endsWith(".py") || filePath.endsWith(".pyi");
}

export async function parsePythonSelection(
  root: string,
  candidates: readonly CandidateFile[],
): Promise<PythonParseResult> {
  const pythonCandidates = candidates.filter((candidate) => isPythonFile(candidate.path));
  const empty = emptyPythonResult();
  if (pythonCandidates.length === 0) return empty;

  const pythonParser = await createPythonParser("python");
  const tomlParser = await createPythonParser("toml");
  try {
    const projectSet = readPythonProjects(root, pythonCandidates, pythonParser, tomlParser);
    const parsed: ParsedPythonFile[] = [];
    let sinceYield = 0;
    for (const candidate of pythonCandidates) {
      // Each file's parse is fully synchronous, so a long run here starves the
      // event loop — timers stop, heartbeats stop, leases expire. Yield to the
      // timer queue every few dozen files so the process stays responsive.
      if (++sinceYield >= 25) {
        sinceYield = 0;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const project = projectSet.configByFile.get(candidate.path);
      if (!project) throw new Error(`Missing Python project metadata for ${candidate.path}`);
      const tree = parseTree(pythonParser, candidate.content, candidate.path);
      try {
        const imports = extractPythonImports(tree.rootNode);
        const symbolResult = extractPythonSymbols(candidate, project.root, tree.rootNode, imports);
        const framework = analyzePythonFrameworks({
          candidate,
          rootNode: tree.rootNode,
          imports: imports.map(toFrameworkBinding),
          config: project,
        } satisfies PythonFrameworkInput);
        parsed.push({
          candidate,
          project,
          moduleName: pythonModuleName(candidate.path, project.root),
          imports,
          symbols: symbolResult.symbols,
          definedNames: symbolResult.definedNames,
          exportedNames: symbolResult.exportedNames,
          hasExplicitExports: symbolResult.hasExplicitExports,
          bindings: createImportBindings(imports),
          calls: extractPythonCalls(tree.rootNode, pythonModuleName(candidate.path, project.root)),
          frameworks: framework.frameworks,
          routes: framework.routes,
          omittedRoutes: framework.omitted,
        });
      } finally {
        tree.delete();
      }
    }

    return resolvePythonFiles(parsed, projectSet.projects);
  } finally {
    pythonParser.delete();
    tomlParser.delete();
  }
}

function emptyPythonResult(): PythonParseResult {
  return {
    edges: [],
    relationships: [],
    routes: [],
    omittedRoutes: [],
    withheldRoutes: [],
    symbols: [],
    projects: [],
    coverage: {
      seen: 0,
      internal: 0,
      external: 0,
      package: 0,
      builtin: 0,
      unresolved: 0,
      unresolvedByReason: {},
      unresolvedReferences: [],
      externalReferences: [],
    },
  };
}

function parseTree(parser: Parser, source: string, filePath: string) {
  const tree = parser.parse(source);
  if (!tree) throw new Error(`Tree-sitter failed to parse ${filePath}`);
  return tree;
}

function extractPythonImports(root: Node): PythonImport[] {
  const imports: PythonImport[] = [];
  const bindings = new Map<string, string>();
  const nodes = [
    ...root.descendantsOfType("import_statement"),
    ...root.descendantsOfType("import_from_statement"),
    ...root.descendantsOfType("future_import_statement"),
  ]
    .sort((a, b) => a.startIndex - b.startIndex);

  for (const node of nodes) {
    const typeOnly = insideTypeChecking(node);
    const statement = node.text;
    if (node.type === "future_import_statement") {
      for (const imported of node.childrenForFieldName("name")) {
        imports.push({
          specifier: "__future__",
          line: node.startPosition.row + 1,
          kind: "from-import",
          typeOnly,
          aliases: [imported.text],
          module: "__future__",
          name: imported.text,
          alias: null,
          statement,
          moduleLevel: isModuleLevel(node),
        });
      }
      continue;
    }
    if (node.type === "import_statement") {
      for (const imported of node.namedChildren) {
        if (imported.type !== "dotted_name" && imported.type !== "aliased_import") continue;
        const nameNode = imported.type === "aliased_import"
          ? imported.childForFieldName("name")
          : imported;
        const moduleName = nameNode?.text;
        if (!moduleName) continue;
        const alias = imported.type === "aliased_import"
          ? imported.childForFieldName("alias")?.text ?? null
          : null;
        const binding = alias ?? moduleName.split(".")[0] ?? moduleName;
        bindings.set(binding, moduleName);
        imports.push({
          specifier: moduleName,
          line: node.startPosition.row + 1,
          kind: "import",
          typeOnly,
          aliases: alias ? [alias] : [],
          module: moduleName,
          name: null,
          alias,
          statement,
          moduleLevel: isModuleLevel(node),
        });
      }
    } else {
      const moduleName = node.childForFieldName("module_name")?.text ?? "";
      for (const imported of node.childrenForFieldName("name")) {
        const importedName = imported.type === "aliased_import"
          ? imported.childForFieldName("name")?.text
          : imported.type === "wildcard_import"
            ? "*"
            : imported.text;
        if (!importedName) continue;
        const alias = imported.type === "aliased_import"
          ? imported.childForFieldName("alias")?.text ?? null
          : null;
        const binding = alias ?? importedName;
        bindings.set(binding, moduleName ? `${moduleName}.${importedName}` : importedName);
        imports.push({
          specifier: moduleName || ".",
          line: node.startPosition.row + 1,
          kind: "from-import",
          typeOnly,
          aliases: [alias ?? importedName],
          module: moduleName,
          name: importedName,
          alias,
          statement,
          moduleLevel: isModuleLevel(node),
        });
      }
    }
  }

  const importedModules = new Map(bindings);
  for (const call of root.descendantsOfType("call")) {
    const functionNode = call.childForFieldName("function");
    if (!functionNode) continue;
    const fullName = resolveImportedName(functionNode.text, importedModules);
    if (functionNode.text !== "__import__" && fullName !== "importlib.import_module") continue;
    const argument = call.childForFieldName("arguments")?.namedChildren[0];
    const literal = argument ? staticPythonString(argument) : null;
    imports.push({
      specifier: literal ?? (argument?.text ? `dynamic:${argument.text}` : "dynamic:import"),
      line: call.startPosition.row + 1,
      kind: "dynamic-import",
      typeOnly: false,
      aliases: [],
      module: literal ?? "",
      name: null,
      alias: null,
      statement: call.text,
      moduleLevel: isModuleLevel(call),
    });
  }

  return imports.sort((a, b) => a.line - b.line || a.statement.localeCompare(b.statement));
}

function insideTypeChecking(node: Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type !== "if_statement") continue;
    const condition = parent.childForFieldName("condition");
    if (condition?.descendantsOfType("identifier").some((identifier) => identifier.text === "TYPE_CHECKING")) {
      return true;
    }
  }
  return false;
}

function isModuleLevel(node: Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "function_definition" || parent.type === "class_definition") return false;
  }
  return true;
}

function extractPythonSymbols(
  candidate: CandidateFile,
  projectRoot: string,
  root: Node,
  imports: readonly PythonImport[],
): { symbols: PythonSymbol[]; definedNames: Set<string>; exportedNames: Set<string>; hasExplicitExports: boolean } {
  const symbols: PythonSymbol[] = [];
  const moduleName = pythonModuleName(candidate.path, projectRoot);
  const definedNames = new Set<string>();
  const explicitExports = extractAllNames(root);

  symbols.push({
    name: moduleName.split(".").at(-1) ?? path.posix.basename(candidate.path, path.posix.extname(candidate.path)),
    qualifiedName: moduleName,
    kind: candidate.path.endsWith("/__init__.py") || candidate.path === "__init__.py" ? "package" : "module",
    file: candidate.path,
    line: 1,
    endLine: Math.max(1, root.endPosition.row + (root.endPosition.column > 0 ? 1 : 0)),
    exported: false,
    decorators: [],
    bases: [],
    annotations: [],
  });

  const walk = (
    node: Node,
    scope: readonly string[],
    moduleLevel: boolean,
    classMember: boolean,
    inheritedDecorators: readonly string[] = [],
  ): void => {
    if (node.type === "decorated_definition") {
      const decorators = node.namedChildren
        .filter((child) => child.type === "decorator")
        .map((child) => child.text);
      const definition = node.childForFieldName("definition");
      if (definition) walk(definition, scope, moduleLevel, classMember, decorators);
      return;
    }

    if (node.type === "class_definition") {
      const name = node.childForFieldName("name")?.text;
      if (!name) return;
      const qualifiedName = [...scope, name].join(".");
      const bases = node.childForFieldName("superclasses")?.namedChildren
        .flatMap((child) => child.type === "argument_list" ? child.namedChildren : [child])
        .filter((base) => base.type !== "keyword_argument")
        .map((base) => base.text) ?? [];
      symbols.push({
        name,
        qualifiedName,
        kind: "class",
        file: candidate.path,
        line: node.startPosition.row + 1,
        endLine: node.endPosition.row + (node.endPosition.column > 0 ? 1 : 0),
        exported: moduleLevel && !name.startsWith("_"),
        decorators: [...inheritedDecorators],
        bases,
        annotations: [],
      });
      if (moduleLevel) definedNames.add(name);
      const body = node.childForFieldName("body");
      if (body) for (const child of body.namedChildren) walk(child, [...scope, name], false, true);
      return;
    }

    if (node.type === "function_definition") {
      const name = node.childForFieldName("name")?.text;
      if (!name) return;
      const qualifiedName = [...scope, name].join(".");
      const asynchronous = node.children.some((child) => child.type === "async");
      symbols.push({
        name,
        qualifiedName,
        kind: classMember ? "method" : asynchronous ? "async-function" : "function",
        file: candidate.path,
        line: node.startPosition.row + 1,
        endLine: node.endPosition.row + (node.endPosition.column > 0 ? 1 : 0),
        exported: moduleLevel && !name.startsWith("_"),
        decorators: [...inheritedDecorators],
        bases: [],
        annotations: extractAnnotations(node),
      });
      if (moduleLevel) definedNames.add(name);
      const body = node.childForFieldName("body");
      if (body) for (const child of body.namedChildren) walk(child, [...scope, name], false, false);
      return;
    }

    if (moduleLevel && node.type === "assignment") {
      const name = node.childForFieldName("left")?.text;
      if (name && /^[A-Za-z_]\w*$/.test(name) && name !== "__all__") {
        const type = node.childForFieldName("type");
        symbols.push({
          name,
          qualifiedName: [...scope, name].join("."),
          kind: "variable",
          file: candidate.path,
          line: node.startPosition.row + 1,
          endLine: node.endPosition.row + (node.endPosition.column > 0 ? 1 : 0),
          exported: !name.startsWith("_"),
          decorators: [],
          bases: [],
          annotations: type ? [type.text] : [],
        });
        definedNames.add(name);
      }
      return;
    }

    if (node.type === "augmented_assignment" || node.type === "assignment") {
      return;
    }

    const isContainer = [
      "module", "block", "if_statement", "elif_clause", "else_clause", "try_statement",
      "except_clause", "finally_clause", "with_statement", "for_statement",
      "while_statement", "match_statement", "case_clause", "expression_statement",
    ].includes(node.type);
    if (isContainer) {
      for (const child of node.namedChildren) {
        walk(child, scope, moduleLevel, classMember);
      }
    }
  };

  const moduleScope = moduleName ? [moduleName] : [];
  for (const node of root.namedChildren) walk(node, moduleScope, true, false);
  for (const found of imports) {
    if (!found.moduleLevel) continue;
    if (found.kind === "import") definedNames.add(found.alias ?? found.module.split(".")[0] ?? found.module);
    if (found.kind === "from-import" && found.name && found.name !== "*") {
      definedNames.add(found.alias ?? found.name);
    }
  }

  const exportedNames = explicitExports ?? new Set(
    symbols.filter((symbol) => symbol.exported).map((symbol) => symbol.name),
  );
  for (const symbol of symbols) {
    if (symbol.kind !== "method" && symbol.kind !== "module" && symbol.kind !== "package") {
      symbol.exported = exportedNames.has(symbol.name);
    }
  }
  return {
    symbols: symbols.sort((a, b) => a.line - b.line || a.qualifiedName.localeCompare(b.qualifiedName)),
    definedNames,
    exportedNames,
    hasExplicitExports: explicitExports !== null,
  };
}

type PythonCall = {
  /** The enclosing function or method, by qualified name. */
  from: string;
  /** The callee as written, e.g. `helper` or `mod.helper`. */
  callee: string;
  line: number;
  endLine: number;
};

// Every call whose callee is written as a name or a dotted name. A call on an
// expression (`self.items.append`, `get().run`) is left out: which function it
// reaches is decided at runtime, and a guess here would be a fabricated edge.
function extractPythonCalls(root: Node, moduleName: string): PythonCall[] {
  const calls: PythonCall[] = [];
  const walk = (node: Node, scope: readonly string[]): void => {
    if (node.type === "decorated_definition") {
      const definition = node.childForFieldName("definition");
      if (definition) walk(definition, scope);
      return;
    }
    if (node.type === "class_definition") {
      const name = node.childForFieldName("name")?.text;
      const body = node.childForFieldName("body");
      if (name && body) for (const child of body.namedChildren) walk(child, [...scope, name]);
      return;
    }
    if (node.type === "function_definition") {
      const name = node.childForFieldName("name")?.text;
      const body = node.childForFieldName("body");
      if (!name || !body) return;
      const inner = [...scope, name];
      for (const child of body.namedChildren) walk(child, inner);
      return;
    }
    if (node.type === "call") {
      const callee = node.childForFieldName("function");
      // `self.x()` and `cls.x()` name a method on the enclosing class, which is
      // a real target; any other attribute chain is decided at runtime.
      const receiver = callee?.type === "attribute" ? callee.childForFieldName("object")?.text ?? null : null;
      const onSelf = receiver === "self" || receiver === "cls";
      // A module alias (`os.getcwd`) is a binding, so it's a name too.
      const onModule = receiver !== null && /^[A-Za-z_]\w*$/.test(receiver);
      if (callee && (callee.type === "identifier" || (callee.type === "attribute" && (onSelf || onModule)))) {
        calls.push({
          from: [...scope].join("."),
          callee: callee.text,
          line: node.startPosition.row + 1,
          endLine: node.endPosition.row + (node.endPosition.column > 0 ? 1 : 0),
        });
      }
    }
    for (const child of node.namedChildren) walk(child, scope);
  };
  for (const node of root.namedChildren) walk(node, moduleName ? [moduleName] : []);
  return calls;
}

// Resolves a written callee to the one symbol it names, or says why it can't.
// Only a name that leads to exactly one definition becomes a resolved call.
function resolvePythonCalls(
  parsed: readonly ParsedPythonFile[],
  index: PythonModuleIndex,
): Relationship[] {
  const byQualifiedName = new Map<string, PythonSymbol>();
  for (const file of parsed) {
    for (const symbol of file.symbols) {
      if (symbol.kind === "module" || symbol.kind === "package") continue;
      byQualifiedName.set(symbol.qualifiedName, symbol);
    }
  }
  const relationships: Relationship[] = [];
  for (const file of parsed) {
    for (const call of file.calls) {
      const [head, ...rest] = call.callee.split(".");
      const binding = file.bindings.get(head);
      let target: PythonSymbol | undefined;
      let status: RelationshipStatus = "unresolved";
      if (binding) {
        const imported = resolvePythonImport(
          file,
          {
            specifier: binding.module,
            line: call.line,
            kind: "from-import",
            typeOnly: false,
            aliases: [],
            module: binding.module,
            name: binding.name,
            alias: head,
            statement: call.callee,
            moduleLevel: true,
          },
          index,
        );
        if (imported.status === "external") {
          status = "external";
        } else if (imported.status === "internal") {
          const importedFile = index.files.get(imported.target);
          const moduleName = importedFile?.moduleName ?? "";
          const name = binding.name === null ? rest[0] : binding.name;
          const qualified = name === undefined ? null : [moduleName, name].join(".");
          target = qualified === null ? undefined : byQualifiedName.get(qualified);
          status = target ? "resolved" : "possible";
        }
      } else if (rest.length === 0) {
        // A bare name is the enclosing scope's own definition, then the module's.
        const scope = call.from.split(".");
        for (let depth = scope.length; depth > 0 && !target; depth--) {
          target = byQualifiedName.get([...scope.slice(0, depth), head].join("."));
        }
        status = target ? "resolved" : "unresolved";
      } else if (head === "self" || head === "cls") {
        // The enclosing class, then its bases: a method it doesn't define may
        // still be inherited, and which one is decided at runtime.
        const scope = call.from.split(".");
        const method = rest.join(".");
        for (let depth = scope.length - 1; depth > 0 && !target; depth--) {
          target = byQualifiedName.get([...scope.slice(0, depth), method].join("."));
        }
        status = target ? "resolved" : "possible";
      }
      relationships.push({
        from: call.from,
        to: target?.qualifiedName ?? null,
        fromKind: "symbol",
        toKind: "symbol",
        kind: "call",
        status,
        language: "python",
        location: { file: file.candidate.path, line: call.line, endLine: call.endLine },
        evidence: call.callee,
        filePath: file.candidate.path,
        metadata: {},
      });
    }
  }
  return relationships;
}

function extractAnnotations(definition: Node): string[] {
  const annotations: string[] = [];
  const parameters = definition.childForFieldName("parameters");
  if (parameters) {
    for (const node of parameters.descendantsOfType([
      "typed_parameter", "typed_default_parameter",
    ])) {
      const type = node.childForFieldName("type");
      if (type) annotations.push(type.text);
    }
  }
  const returnType = definition.childForFieldName("return_type");
  if (returnType) annotations.push(returnType.text);
  return [...new Set(annotations)];
}

function extractAllNames(root: Node): Set<string> | null {
  let names: Set<string> | null = null;
  for (const assignment of root.descendantsOfType(["assignment", "augmented_assignment"])) {
    if (assignment.childForFieldName("left")?.text !== "__all__") continue;
    const right = assignment.childForFieldName("right");
    if (!right) continue;
    const values = right.descendantsOfType("string")
      .map(staticPythonString)
      .filter((value): value is string => value !== null);
    names ??= new Set<string>();
    for (const value of values) names.add(value);
  }
  return names;
}

function createImportBindings(imports: readonly PythonImport[]): Map<string, { module: string; name: string | null }> {
  const bindings = new Map<string, { module: string; name: string | null }>();
  for (const found of imports) {
    if (found.kind === "import") {
      bindings.set(found.alias ?? found.module.split(".")[0] ?? found.module, {
        module: found.module,
        name: null,
      });
    } else if (found.kind === "from-import" && found.name && found.name !== "*") {
      bindings.set(found.alias ?? found.name, { module: found.module, name: found.name });
    }
  }
  return bindings;
}

function toFrameworkBinding(found: PythonImport): PythonImportBinding {
  return {
    module: found.module,
    name: found.name,
    alias: found.alias,
    line: found.line,
  };
}

function resolveImportedName(value: string, bindings: ReadonlyMap<string, string>): string {
  const [first, ...rest] = value.split(".");
  const target = bindings.get(first);
  return target ? [target, ...rest].join(".") : value;
}

function staticPythonString(node: Node): string | null {
  if (node.type !== "string") return null;
  const text = node.text;
  const start = text.search(/['"]/);
  if (start < 0) return null;
  const quote = text[start];
  const size = text.slice(start).startsWith(quote.repeat(3)) ? 3 : 1;
  if (!text.endsWith(quote.repeat(size))) return null;
  const body = text.slice(start + size, -size);
  if (quote === "'") return body.replace(/\\(['\\])/g, "$1");
  try {
    const value: unknown = JSON.parse(`"${body.replace(/"/g, '\\"')}"`);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function pythonModuleName(filePath: string, projectRoot: string): string {
  let relative = projectRoot === "." ? filePath : filePath.slice(projectRoot.length + 1);
  relative = relative.replace(/\.pyi?$/, "");
  const parts = relative.split("/");
  if (parts[0] === "src") parts.shift();
  if (parts[parts.length - 1] === "__init__") parts.pop();
  return parts.join(".");
}

function resolvePythonFiles(parsed: ParsedPythonFile[], projects: PythonProject[]): PythonParseResult {
  const index = buildModuleIndex(parsed);
  const fileByPath = new Map(parsed.map((file) => [file.candidate.path, file]));
  const edges: Edge[] = [];
  const relationships: Relationship[] = [];
  const unresolvedReferences: PythonParseResult["coverage"]["unresolvedReferences"] = [];
  const externalReferences: PythonParseResult["coverage"]["externalReferences"] = [];
  const unresolvedByReason: Record<string, number> = {};
  const frameworkNames = new Map<string, Set<string>>();
  let seen = 0;
  let internal = 0;
  let external = 0;
  let builtinCount = 0;
  let packageCount = 0;
  let unresolved = 0;

  for (const file of parsed) {
    for (const framework of file.frameworks) {
      const names = frameworkNames.get(file.project.path) ?? new Set<string>();
      names.add(framework);
      frameworkNames.set(file.project.path, names);
    }
    for (const found of file.imports) {
      seen++;
      const outcome = resolvePythonImport(file, found, index);
      const isFileTarget = outcome.status === "internal" && fileByPath.has(outcome.target);
      if (outcome.status === "internal") {
        internal++;
        if (isFileTarget) {
          edges.push({
            source: file.candidate.path,
            target: outcome.target,
            kind: "import",
            typeOnly: found.typeOnly,
            specifier: found.specifier,
            line: found.line,
          });
        }
        relationships.push({
          from: file.candidate.path,
          to: outcome.target,
          fromKind: "file",
          toKind: "file",
          kind: "import",
          status: "resolved",
          language: "python",
          location: { file: file.candidate.path, line: found.line, endLine: found.line },
          evidence: found.statement,
          filePath: file.candidate.path,
          metadata: {},
        });
      } else if (outcome.status === "external") {
        external++;
        externalReferences.push({
          from: file.candidate.path,
          specifier: found.specifier,
          line: found.line,
          kind: outcome.external === "builtin" ? "builtin" : "package",
        });
        if (outcome.external === "builtin") builtinCount++;
        else packageCount++;
        relationships.push({
          from: file.candidate.path,
          to: null,
          fromKind: "file",
          toKind: "file",
          kind: "import",
          status: "external",
          language: "python",
          location: { file: file.candidate.path, line: found.line, endLine: found.line },
          evidence: found.statement,
          filePath: file.candidate.path,
          metadata: {},
        });
      } else {
        unresolved++;
        unresolvedByReason[outcome.reason] = (unresolvedByReason[outcome.reason] ?? 0) + 1;
        unresolvedReferences.push({
          from: file.candidate.path,
          specifier: found.specifier,
          line: found.line,
          reason: outcome.reason,
          status: outcome.reason === "ambiguous-module" ? "ambiguous" : "unresolved",
          detail: outcome.detail,
        });
        relationships.push({
          from: file.candidate.path,
          to: null,
          fromKind: "file",
          toKind: "file",
          kind: "import",
          status: outcome.reason === "ambiguous-module" ? "ambiguous" : "unresolved",
          language: "python",
          location: { file: file.candidate.path, line: found.line, endLine: found.line },
          evidence: found.statement,
          filePath: file.candidate.path,
          metadata: {},
        });
      }
    }
  }

  addImportedPythonSymbols(parsed, index);
  for (const project of projects) {
    project.frameworks = [...(frameworkNames.get(project.path) ?? [])].sort((a, b) => a.localeCompare(b));
  }

  const symbols = parsed.flatMap((file) => file.symbols);
  relationships.push(...resolveInheritance(parsed, symbols, index));
  relationships.push(...resolvePythonCalls(parsed, index));
  for (const symbol of symbols) {
    if (symbol.exported) {
      relationships.push({
        from: symbol.file,
        to: symbol.qualifiedName,
        fromKind: "file",
        toKind: "symbol",
        kind: "export",
        status: "resolved",
        language: "python",
        location: { file: symbol.file, line: symbol.line, endLine: symbol.endLine },
        evidence: symbol.qualifiedName,
        filePath: symbol.file,
        metadata: {},
      });
    }
  }

  return {
    edges: dedupePythonEdges(edges),
    relationships,
    routes: parsed.flatMap((file) => file.routes)
      .sort((a, b) => a.pattern.localeCompare(b.pattern) || a.method.localeCompare(b.method) || a.file.localeCompare(b.file)),
    omittedRoutes: parsed.flatMap((file) => file.omittedRoutes)
      .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    withheldRoutes: [],
    symbols,
    projects,
    coverage: {
      seen,
      internal,
      external,
      package: packageCount,
      builtin: builtinCount,
      unresolved,
      unresolvedByReason,
      unresolvedReferences,
      externalReferences,
    },
  };
}

function buildModuleIndex(parsed: readonly ParsedPythonFile[]): PythonModuleIndex {
  const modules = new Map<string, Map<string, ModuleTarget[]>>();
  const packageDirectories = new Map<string, Map<string, string[]>>();
  const files = new Map(parsed.map((file) => [file.candidate.path, file]));
  for (const file of parsed) {
    const root = file.project.root;
    const moduleName = file.moduleName;
    const relative = root === "." ? file.candidate.path : file.candidate.path.slice(root.length + 1);
    const parts = relative.split("/");
    const inSrc = parts[0] === "src";
    if (inSrc) parts.shift();
    const isPackage = parts[parts.length - 1]?.replace(/\.pyi?$/, "") === "__init__";
    const targetPath = file.candidate.path;
    const target: ModuleTarget = { path: targetPath, candidate: file.candidate, kind: isPackage ? "package" : "module" };
    addModuleTarget(modules, root, moduleName, target);

    const sourcePrefix = inSrc ? "src" : "";
    const fileParts = parts.slice(0, -1);
    for (let i = 1; i <= fileParts.length; i++) {
      const packageName = fileParts.slice(0, i).join(".");
      const directory = repositoryDirectory(
        root,
        [sourcePrefix, ...fileParts.slice(0, i)].filter(Boolean).join("/"),
      );
      addPackageDirectory(packageDirectories, root, packageName, directory);
    }
    if (isPackage) {
      const packageName = moduleName;
      const directoryParts = parts.slice(0, -1);
      const directory = repositoryDirectory(
        root,
        [sourcePrefix, ...directoryParts].filter(Boolean).join("/") || ".",
      );
      addPackageDirectory(packageDirectories, root, packageName, directory);
    }
  }
  return { modules, packageDirectories, files };
}

function addModuleTarget(
  modules: Map<string, Map<string, ModuleTarget[]>>,
  root: string,
  name: string,
  target: ModuleTarget,
): void {
  if (!name) return;
  const scope = modules.get(root) ?? new Map<string, ModuleTarget[]>();
  const targets = scope.get(name) ?? [];
  if (!targets.some((existing) => existing.path === target.path)) targets.push(target);
  scope.set(name, targets);
  modules.set(root, scope);
}

function addPackageDirectory(
  directories: Map<string, Map<string, string[]>>,
  root: string,
  name: string,
  directory: string,
): void {
  if (!name) return;
  const scope = directories.get(root) ?? new Map<string, string[]>();
  const paths = scope.get(name) ?? [];
  if (!paths.includes(directory)) paths.push(directory);
  scope.set(name, paths);
  directories.set(root, scope);
}

function repositoryDirectory(projectRoot: string, relativeDirectory: string): string {
  if (relativeDirectory === ".") return projectRoot;
  return projectRoot === "." ? relativeDirectory : path.posix.join(projectRoot, relativeDirectory);
}

function resolvePythonImport(file: ParsedPythonFile, found: PythonImport, index: PythonModuleIndex): PythonResolution {
  if (found.kind === "dynamic-import" && found.module === "") {
    return {
      status: "unresolved",
      reason: "non-literal-dynamic-import",
      detail: "the module name is computed at runtime",
    };
  }

  let moduleName = found.module;
  if (moduleName.startsWith(".")) {
    if (found.kind === "dynamic-import") {
      return {
        status: "unresolved",
        reason: "non-literal-dynamic-import",
        detail: "relative dynamic imports depend on runtime package context",
      };
    }
    const resolved = resolveRelativeModule(file, moduleName);
    if (!resolved) {
      return { status: "unresolved", reason: "file-not-found", detail: "relative import escapes the Python project root" };
    }
    moduleName = resolved;
  }

  if (found.kind === "from-import" && found.name && found.name !== "*") {
    const childModule = moduleName ? `${moduleName}.${found.name}` : found.name;
    const child = findModule(index, file.project.root, childModule);
    if (child.status !== "missing") return moduleLookupStatus(child);
  }

  if (!moduleName) {
    return { status: "unresolved", reason: "python-module-not-found", detail: "import has no resolvable module name" };
  }
  const direct = findModule(index, file.project.root, moduleName);
  if (direct.status !== "missing") return moduleLookupStatus(direct);

  if (found.kind === "from-import" && found.name && found.name !== "*") {
    const base = findModule(index, file.project.root, moduleName);
    if (base.status === "internal") {
      const targetFile = index.files.get(base.target);
      if (targetFile?.definedNames.has(found.name)) return base;
      return {
        status: "unresolved",
        reason: "ambiguous-module",
        detail: `${found.name} may be provided dynamically by ${moduleName}`,
      };
    }
  }

  return classifyNonInternalImport(moduleName, file.project);
}

function resolveRelativeModule(file: ParsedPythonFile, relative: string): string | null {
  const prefix = relative.match(/^(\.+)/)?.[1] ?? "";
  const level = prefix.length;
  if (level === 0) return relative;
  const from = file.moduleName.split(".");
  const isInit = file.candidate.path.endsWith("/__init__.py") || file.candidate.path === "__init__.py";
  const packageParts = isInit ? from : from.slice(0, -1);
  if (level > packageParts.length + 1) return null;
  const base = packageParts.slice(0, packageParts.length - level + 1);
  const remainder = relative.slice(level).split(".").filter(Boolean);
  return [...base, ...remainder].join(".");
}

function findModule(
  index: PythonModuleIndex,
  projectRoot: string,
  moduleName: string,
): { status: "internal"; target: string } | { status: "ambiguous"; detail: string } | { status: "missing" } {
  const targets = index.modules.get(projectRoot)?.get(moduleName) ?? [];
  const sourceTargets = preferPythonSources(targets);
  if (sourceTargets.length === 1) return { status: "internal", target: sourceTargets[0].path };
  if (sourceTargets.length > 1) {
    return { status: "ambiguous", detail: `${moduleName} matches multiple repository modules` };
  }
  const directories = index.packageDirectories.get(projectRoot)?.get(moduleName) ?? [];
  if (directories.length === 1) return { status: "internal", target: directories[0] };
  if (directories.length > 1) return { status: "ambiguous", detail: `${moduleName} matches multiple namespace packages` };
  return { status: "missing" };
}

function moduleLookupStatus(result: ReturnType<typeof findModule>): PythonResolution {
  if (result.status === "internal") return result;
  if (result.status === "ambiguous") {
    return { status: "unresolved", reason: "ambiguous-module", detail: result.detail };
  }
  return {
    status: "unresolved",
    reason: "python-module-not-found",
    detail: "module was not found",
  };
}

function preferPythonSources(targets: readonly ModuleTarget[]): ModuleTarget[] {
  const implementations = targets.filter((target) => !target.path.endsWith(".pyi"));
  return implementations.length > 0 ? implementations : [...targets];
}

function classifyNonInternalImport(
  moduleName: string,
  project: PythonProjectConfig,
): PythonResolution {
  const top = moduleName.replace(/^\.+/, "").split(".")[0] ?? "";
  if (STDLIB.has(top)) return { status: "external", external: "builtin" };
  const distribution = IMPORT_DISTRIBUTIONS[top] ?? top;
  const normalized = normalizeDistribution(distribution);
  if (KNOWN_EXTERNAL.has(normalized) || project.dependencyNames.has(normalized)) {
    return { status: "external", external: "package" };
  }
  return {
    status: "unresolved",
    reason: "python-module-not-found",
    detail: `no repository module or declared dependency matches ${moduleName}`,
  };
}

function addImportedPythonSymbols(parsed: readonly ParsedPythonFile[], index: PythonModuleIndex): void {
  for (const file of parsed) {
    for (const found of file.imports) {
      if (!found.moduleLevel || found.kind !== "from-import" || !found.name || found.name === "*") continue;
      const imported = resolvePythonImport(file, found, index);
      if (imported.status !== "internal") continue;
      const target = index.files.get(imported.target);
      const sourceSymbol = target?.symbols.find((symbol) => symbol.name === found.name);
      if (!sourceSymbol) continue;
      const name = found.alias ?? found.name;
      const qualifiedName = `${file.moduleName}.${name}`;
      if (file.symbols.some((symbol) => symbol.qualifiedName === qualifiedName)) continue;
      const exported = file.exportedNames.has(name) || (!file.hasExplicitExports && !name.startsWith("_"));
      file.symbols.push({
        ...sourceSymbol,
        name,
        qualifiedName,
        file: file.candidate.path,
        line: found.line,
        endLine: found.line,
        exported,
        decorators: [],
      });
    }
  }
}

function normalizeDistribution(value: string): string {
  return value.toLowerCase().replace(/[-_.]+/g, "-");
}

function resolveInheritance(
  parsed: readonly ParsedPythonFile[],
  symbols: readonly PythonSymbol[],
  index: PythonModuleIndex,
): Relationship[] {
  const classes = symbols.filter((symbol) => symbol.kind === "class");
  const relationships: Relationship[] = [];
  for (const file of parsed) {
    for (const symbol of file.symbols.filter((entry) => entry.kind === "class")) {
      for (const base of symbol.bases) {
        const basePath = base.replace(/\[[\s\S]*$/, "");
        const simpleBase = basePath.split(".").pop() ?? basePath;
        const local = classes.filter((candidate) =>
          candidate.file === symbol.file && candidate.name === simpleBase
          && candidate.line < symbol.line,
        );
        let status: RelationshipStatus = "unresolved";
        let target: string | null = null;
        if (local.length === 1) {
          status = "resolved";
          target = local[0].qualifiedName;
        } else if (local.length > 1) {
          status = "ambiguous";
        } else if (BUILTIN_BASES.has(simpleBase)) {
          status = "external";
        } else {
          const fromImport = file.imports.find((entry) =>
            entry.kind === "from-import" && (entry.alias ?? entry.name) === basePath,
          );
          const importedModule = fromImport
            ? resolvePythonImport(file, fromImport, index)
            : null;
          if (fromImport && importedModule?.status === "internal") {
            const importedFile = index.files.get(importedModule.target);
            const importedSymbol = importedFile?.symbols.find((candidate) =>
              candidate.kind === "class" && candidate.name === fromImport.name,
            );
            if (importedSymbol) {
              status = "resolved";
              target = importedSymbol.qualifiedName;
            } else {
              status = "possible";
              target = importedModule.target;
            }
          } else if (fromImport && importedModule?.status === "external") {
            status = "external";
          } else if (fromImport && importedModule?.status === "unresolved") {
            status = importedModule.reason === "ambiguous-module" ? "ambiguous" : "unresolved";
          } else {
            const moduleBinding = file.bindings.entries().find(([binding]) =>
              basePath.startsWith(`${binding}.`),
            );
            if (moduleBinding && moduleBinding[1].name === null) {
              const suffix = basePath.slice(moduleBinding[0].length + 1).split(".");
              const className = suffix.pop() ?? simpleBase;
              const moduleName = [
                moduleBinding[1].module,
                ...suffix,
              ].join(".");
              const moduleTarget = moduleName.startsWith(".")
                ? resolveRelativeModule(file, moduleName)
                : moduleName;
              const resolution = moduleTarget
                ? findModule(index, file.project.root, moduleTarget)
                : { status: "missing" as const };
              if (resolution.status === "internal") {
                const importedClass = index.files.get(resolution.target)?.symbols.find((candidate) =>
                  candidate.kind === "class" && candidate.name === className,
                );
                status = importedClass ? "resolved" : "possible";
                target = importedClass?.qualifiedName ?? resolution.target;
              } else if (resolution.status === "ambiguous") {
                status = "ambiguous";
              } else if (classifyNonInternalImport(moduleName, file.project).status === "external") {
                status = "external";
              }
            }
          }
        }
        relationships.push({
          from: symbol.qualifiedName,
          to: target,
          fromKind: "symbol",
          toKind: target === null ? "file" : "symbol",
          kind: "inheritance",
          status,
          language: "python",
          location: { file: symbol.file, line: symbol.line, endLine: symbol.line },
          evidence: base,
          filePath: symbol.file,
          metadata: {},
        });
      }
    }
  }
  return relationships;
}

function dedupePythonEdges(edges: readonly Edge[]): Edge[] {
  const unique = new Map<string, Edge>();
  for (const edge of edges) {
    const key = `${edge.source}\0${edge.target}\0${edge.kind}`;
    const existing = unique.get(key);
    if (!existing) unique.set(key, edge);
    else if (existing.typeOnly && !edge.typeOnly) unique.set(key, { ...existing, typeOnly: false });
  }
  return [...unique.values()].sort((a, b) =>
    a.source.localeCompare(b.source) || a.target.localeCompare(b.target) || a.kind.localeCompare(b.kind),
  );
}
