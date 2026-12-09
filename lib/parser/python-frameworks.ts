import type { Node } from "web-tree-sitter";
import type { CandidateFile } from "./walk.ts";
import type { PythonProjectConfig } from "./python-projects.ts";
import type { OmittedRoute, Route } from "./types.ts";

export type PythonImportBinding = {
  module: string;
  name: string | null;
  alias: string | null;
  line: number;
};

export type PythonFrameworkInput = {
  candidate: CandidateFile;
  rootNode: Node;
  imports: readonly PythonImportBinding[];
  config: PythonProjectConfig;
};

export type PythonFrameworkOutput = {
  frameworks: string[];
  routes: Route[];
  omitted: OmittedRoute[];
};

export type PythonFrameworkAdapter = {
  id: string;
  importRoots: readonly string[];
  distributionNames: readonly string[];
};

export const PYTHON_FRAMEWORK_ADAPTERS: readonly PythonFrameworkAdapter[] = [
  { id: "FastAPI", importRoots: ["fastapi"], distributionNames: ["fastapi"] },
  { id: "Flask", importRoots: ["flask"], distributionNames: ["flask"] },
  { id: "Django", importRoots: ["django"], distributionNames: ["django"] },
  { id: "PyTorch", importRoots: ["torch"], distributionNames: ["torch"] },
  { id: "NumPy", importRoots: ["numpy"], distributionNames: ["numpy"] },
  { id: "SciPy", importRoots: ["scipy"], distributionNames: ["scipy"] },
  { id: "pandas", importRoots: ["pandas"], distributionNames: ["pandas"] },
  { id: "scikit-learn", importRoots: ["sklearn"], distributionNames: ["scikit-learn"] },
  { id: "TensorFlow", importRoots: ["tensorflow"], distributionNames: ["tensorflow"] },
  { id: "JAX", importRoots: ["jax", "jaxlib"], distributionNames: ["jax", "jaxlib"] },
];

export function analyzePythonFrameworks(input: PythonFrameworkInput): PythonFrameworkOutput {
  const bindings = createBindings(input.imports);
  const frameworks = PYTHON_FRAMEWORK_ADAPTERS
    .filter((adapter) =>
      input.imports.some((found) => adapter.importRoots.includes(rootName(found.module)))
      || adapter.distributionNames.some((name) => input.config.dependencyNames.has(normalizeDistribution(name))),
    )
    .map((adapter) => adapter.id);
  const routes: Route[] = [];
  const omitted: OmittedRoute[] = [];

  if (frameworks.includes("FastAPI") || frameworks.includes("Flask")) {
    const instances = findWebInstances(input.rootNode, bindings);
    for (const decorated of input.rootNode.descendantsOfType("decorated_definition")) {
      for (const decorator of decorated.namedChildren.filter((child) => child.type === "decorator")) {
        const call = decorator.namedChildren[0];
        if (call?.type !== "call") continue;
        const functionNode = call.childForFieldName("function");
        if (functionNode?.type !== "attribute") continue;
        const receiver = functionNode.childForFieldName("object")?.text;
        const method = functionNode.childForFieldName("attribute")?.text;
        if (!receiver || !method) continue;
        const framework = instances.get(receiver);
        if (!framework) continue;
        const supportedMethods = framework === "FastAPI"
          ? ["get", "post", "put", "patch", "delete", "options", "head", "api_route"]
          : ["route", "get", "post", "put", "patch", "delete", "options", "head"];
        if (!supportedMethods.includes(method)) continue;
        const route = webRoute(input.candidate.path, decorator, call, method, framework);
        if (route.route) routes.push(...route.route);
        if (route.omitted) omitted.push(route.omitted);
      }
    }
  }

  if (frameworks.includes("Django")) {
    for (const call of input.rootNode.descendantsOfType("call")) {
      const functionNode = call.childForFieldName("function");
      if (!functionNode) continue;
      const canonical = canonicalName(functionNode.text, bindings);
      if (!["django.urls.path", "django.urls.re_path", "django.conf.urls.url"].includes(canonical)) continue;
      const argument = call.childForFieldName("arguments")?.namedChildren
        .find((child) => child.type !== "keyword_argument");
      const pattern = argument ? staticString(argument) : null;
      if (pattern === null) {
        omitted.push({
          file: input.candidate.path,
          line: call.startPosition.row + 1,
          reason: "Django URL pattern is not a literal string",
        });
        continue;
      }
      routes.push({
        file: input.candidate.path,
        method: "ALL",
        pattern: normalizePattern(pattern),
        line: call.startPosition.row + 1,
      });
    }
  }

  return {
    frameworks: [...new Set(frameworks)].sort((a, b) => a.localeCompare(b)),
    routes,
    omitted,
  };
}

function createBindings(imports: readonly PythonImportBinding[]): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const found of imports) {
    if (found.name) {
      const binding = found.alias ?? found.name;
      bindings.set(binding, `${found.module}.${found.name}`);
    } else {
      const binding = found.alias ?? found.module.split(".")[0] ?? found.module;
      bindings.set(binding, found.module);
    }
  }
  return bindings;
}

function findWebInstances(root: Node, bindings: ReadonlyMap<string, string>): Map<string, "FastAPI" | "Flask"> {
  const instances = new Map<string, "FastAPI" | "Flask">();
  for (const assignment of root.descendantsOfType(["assignment", "augmented_assignment"])) {
    const name = assignment.childForFieldName("left");
    const value = assignment.childForFieldName("right");
    if (!name || name.type !== "identifier" || value?.type !== "call") continue;
    const constructor = value.childForFieldName("function");
    if (!constructor) continue;
    const resolved = canonicalName(constructor.text, bindings);
    if (["fastapi.FastAPI", "fastapi.APIRouter"].includes(resolved)) instances.set(name.text, "FastAPI");
    if (["flask.Flask", "flask.Blueprint"].includes(resolved)) instances.set(name.text, "Flask");
  }
  return instances;
}

function webRoute(
  file: string,
  decorator: Node,
  call: Node,
  methodName: string,
  framework: "FastAPI" | "Flask",
): { route: Route[] | null; omitted: OmittedRoute | null } {
  const argumentsNode = call.childForFieldName("arguments");
  const argumentsList = argumentsNode?.namedChildren ?? [];
  const pathArgument = argumentsList.find((argument) => argument.type !== "keyword_argument");
  const pattern = pathArgument ? staticString(pathArgument) : null;
  if (pattern === null) {
    return {
      route: null,
      omitted: {
        file,
        line: decorator.startPosition.row + 1,
        reason: `${framework} route pattern is not a literal string`,
      },
    };
  }

  const methodsKeyword = argumentsList.find((argument) =>
    argument.type === "keyword_argument" && argument.childForFieldName("name")?.text === "methods",
  );
  const explicitMethods = methodsKeyword?.childForFieldName("value")
    ? staticStringArray(methodsKeyword.childForFieldName("value")!)
    : [];
  const methods = methodName === "route"
    ? explicitMethods.length > 0 ? explicitMethods : ["GET"]
    : methodName === "api_route"
      ? explicitMethods
      : [methodName.toUpperCase()];

  if (methods.length === 0) {
    return {
      route: null,
      omitted: {
        file,
        line: decorator.startPosition.row + 1,
        reason: `${framework} route methods are dynamic`,
      },
    };
  }

  return {
    route: methods.map((method) => ({
      file,
      method: method.toUpperCase(),
      pattern: normalizePattern(pattern),
      line: decorator.startPosition.row + 1,
    })),
    omitted: null,
  };
}

function staticString(node: Node): string | null {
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

function staticStringArray(node: Node): string[] {
  return node.type === "list" || node.type === "tuple"
    ? node.namedChildren.map(staticString).filter((value): value is string => value !== null)
    : [];
}

function canonicalName(value: string, bindings: ReadonlyMap<string, string>): string {
  const [first, ...rest] = value.split(".");
  const target = bindings.get(first);
  return target ? [target, ...rest].join(".") : value;
}

function rootName(value: string): string {
  return value.replace(/^\.+/, "").split(".")[0] ?? "";
}

function normalizeDistribution(value: string): string {
  return value.toLowerCase().replace(/[-_.]+/g, "-");
}

function normalizePattern(pattern: string): string {
  return pattern.startsWith("/") ? pattern : `/${pattern}`;
}
