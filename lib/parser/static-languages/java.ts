import { lstatSync, readFileSync, type Stats } from "node:fs";
import nativePath from "node:path";
import { posix as path } from "node:path";
import { createTreeSitterParser } from "./tree-sitter.ts";
import type { StaticLanguageResult } from "./types.ts";
import type { CandidateFile } from "../walk.ts";
import type {
  ExternalKind,
  PackageRecord,
  Relationship,
  SourceLocation,
  UnifiedSymbol,
  UnifiedUnresolvedReference,
} from "../types.ts";

export type JavaInputFile = {
  path: string;
  content: string;
};

type JavaImport = {
  specifier: string;
  line: number;
  wildcard: boolean;
  static: boolean;
};

type JavaType = {
  name: string;
  qualifiedName: string;
  file: string;
  packageName: string;
};

type JavaInheritanceReference = {
  from: string;
  typeName: string;
  file: string;
  line: number;
  endLine: number;
  evidence: string;
};

type ProjectMetadata = {
  path: string;
  name: string | null;
  frameworks: string[];
};

type ResolvedType =
  | { status: "resolved"; target: JavaType }
  | { status: "external"; external: ExternalKind }
  | { status: "ambiguous" }
  | { status: "unresolved" };

const JAVA_METADATA_FILES = [
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
] as const;

const EMPTY_COUNTS = (): StaticLanguageResult["coverage"]["imports"] => ({
  seen: 0,
  internal: 0,
  external: 0,
  excluded: 0,
  unresolved: 0,
});

const normalizePath = (path: string): string =>
  path.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+/g, "/");

const dirname = (path: string): string => {
  const index = path.lastIndexOf("/");
  return index < 0 ? "." : index === 0 ? "/" : path.slice(0, index);
};

const isWithin = (path: string, root: string): boolean =>
  root === "." || path === root || path.startsWith(`${root}/`);

const nodeText = (node: { text: string } | null): string => node?.text ?? "";

const identifiersIn = (node: { namedChildren: { type: string; text: string }[] }): string[] =>
  node.namedChildren
    .filter((child) =>
      child.type === "identifier" ||
      child.type === "type_identifier" ||
      child.type === "scoped_identifier" ||
      child.type === "scoped_type_identifier",
    )
    .map((child) => child.text);

function packageRootFromSourcePath(path: string): string | null {
  const match = /^(.*?)(?:\/src\/(?:main|test)\/java)\//.exec(path);
  if (!match) return null;
  return match[1] || ".";
}

function sourceBaseFromPath(path: string): string | null {
  const match = /^(.*?)(?:\/)?(src\/(?:main|test)\/java)(?:\/|$)/.exec(path);
  if (!match) return null;
  return [match[1], match[2]].filter(Boolean).join("/");
}

function metadataFromFile(file: JavaInputFile): ProjectMetadata | null {
  const path = normalizePath(file.path);
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  if (fileName === "pom.xml") {
    validateXmlStructure(file.content, path);
    const projectBody = /<project\b[^>]*>([\s\S]*?)<\/project>/.exec(file.content)?.[1];
    if (!projectBody) {
      throw new Error(`Unable to parse Maven metadata in ${path}: missing a complete <project> element.`);
    }
    const withoutParent = projectBody.replace(/<parent\b[^>]*>[\s\S]*?<\/parent>/, "");
    const artifactId = /<artifactId>\s*([^<]+?)\s*<\/artifactId>/.exec(withoutParent)?.[1] ?? null;
    const name = /<name>\s*([^<]+?)\s*<\/name>/.exec(withoutParent)?.[1] ?? artifactId;
    const dependencyBlocks = [...projectBody.matchAll(/<dependency\b[^>]*>([\s\S]*?)<\/dependency>/g)]
      .map((match) => match[1] ?? "")
      .join("\n");
    const springMetadata =
      /<groupId>\s*org\.springframework(?:\.boot)?\s*<\/groupId>/i.test(dependencyBlocks) ||
      /<artifactId>\s*spring-boot-[^<]+<\/artifactId>/i.test(dependencyBlocks) ||
      /<groupId>\s*org\.springframework\.boot\s*<\/groupId>/i.test(projectBody);
    const frameworks = springMetadata ? ["spring"] : [];
    return { path: dirname(path), name, frameworks };
  }

  if (
    fileName === "build.gradle" ||
    fileName === "build.gradle.kts" ||
    fileName === "settings.gradle" ||
    fileName === "settings.gradle.kts"
  ) {
    const name = /(?:rootProject\.name|project\.name)\s*=\s*['"]([^'"]+)['"]/.exec(file.content)?.[1] ?? null;
    const springMetadata =
      /\b(?:implementation|api|compileOnly|runtimeOnly|testImplementation|classpath)\s*(?:\(\s*)?['"]org\.springframework(?:\.boot)?:[^'"]+['"]/.test(file.content);
    const frameworks = springMetadata ? ["spring"] : [];
    return { path: dirname(path), name, frameworks };
  }
  return null;
}

function validateXmlStructure(content: string, filePath: string): void {
  const xml = content
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!DOCTYPE\b[^>]*>/gi, "")
    .replace(/<\?[\s\S]*?\?>/g, "");
  const openElements: string[] = [];
  let rootElement: string | null = null;
  let cursor = 0;

  while (true) {
    const start = xml.indexOf("<", cursor);
    if (start < 0) break;
    let quote: "'" | '"' | null = null;
    let end = start + 1;
    for (; end < xml.length; end++) {
      const character = xml[end];
      if (quote) {
        if (character === quote) quote = null;
      } else if (character === "'" || character === '"') {
        quote = character;
      } else if (character === ">") {
        break;
      }
    }
    if (end === xml.length) throw new Error(`Unable to parse Maven metadata in ${filePath}: unterminated XML tag.`);

    const tag = xml.slice(start + 1, end).trim();
    cursor = end + 1;
    if (tag.startsWith("!")) continue;
    const parsedTag = /^(\/?)([A-Za-z_][\w:.-]*)([\s\S]*)$/.exec(tag);
    if (!parsedTag) throw new Error(`Unable to parse Maven metadata in ${filePath}: invalid XML tag.`);

    const closing = parsedTag[1] === "/";
    const name = parsedTag[2];
    const rest = parsedTag[3].trim();
    if (closing) {
      if (rest || openElements.pop() !== name) {
        throw new Error(`Unable to parse Maven metadata in ${filePath}: mismatched XML closing tag ${name}.`);
      }
    } else {
      if (openElements.length === 0) {
        if (rootElement !== null) {
          throw new Error(`Unable to parse Maven metadata in ${filePath}: multiple XML root elements.`);
        }
        rootElement = name;
      }
      if (!rest.endsWith("/")) openElements.push(name);
    }
  }

  if (rootElement !== "project") {
    throw new Error(`Unable to parse Maven metadata in ${filePath}: expected a <project> root element.`);
  }
  if (openElements.length > 0) {
    throw new Error(`Unable to parse Maven metadata in ${filePath}: unclosed XML element ${openElements[openElements.length - 1]}.`);
  }
}

function firstTypeName(text: string): string {
  const withoutAnnotations = text.replace(/@[A-Za-z_$][\w$.]*(?:\([^)]*\))?\s*/g, "");
  const rawType = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/.exec(withoutAnnotations)?.[1];
  return rawType ?? "";
}

function isPublic(node: {
  children: { type: string; children: { type: string }[] }[];
}): boolean {
  return node.children.some(
    (child) =>
      child.type === "modifiers" &&
      child.children.some((modifier) => modifier.type === "public"),
  );
}

function location(file: string, line: number, endLine: number | null): SourceLocation {
  return { file, line, endLine };
}

function makeProjectRecords(
  javaFiles: readonly string[],
  metadata: readonly ProjectMetadata[],
  symbols: readonly UnifiedSymbol[],
  springFiles: ReadonlySet<string>,
): PackageRecord[] {
  const roots = new Set<string>();
  for (const file of javaFiles) roots.add(packageRootFromSourcePath(file) ?? ".");
  for (const entry of metadata) {
    if (javaFiles.some((file) => isWithin(file, entry.path))) roots.add(entry.path);
  }

  return [...roots]
    .sort((left, right) => left.localeCompare(right))
    .map((root) => {
      const candidates = metadata
        .filter((entry) => isWithin(root, entry.path) || isWithin(entry.path, root))
        .sort((left, right) => right.path.length - left.path.length);
      const project = candidates.find((entry) => isWithin(root, entry.path)) ?? candidates[0];
      const rootFiles = javaFiles.filter((file) => isWithin(file, root));
      const frameworks = new Set(
        metadata
          .filter((entry) => entry.path === root)
          .flatMap((entry) => entry.frameworks),
      );
      if (frameworks.size === 0) {
        for (const framework of project?.frameworks ?? []) frameworks.add(framework);
      }
      if (rootFiles.some((file) => springFiles.has(file))) frameworks.add("spring");
      const entryPoints = symbols
        .filter(
          (symbol) =>
            rootFiles.includes(symbol.location.file) &&
            symbol.kind === "method" &&
            symbol.name === "main" &&
            symbol.evidence.includes("public static void main"),
        )
        .map((symbol) => symbol.location.file);
      return {
        path: root,
        language: "java" as const,
        name: project?.name ?? null,
        frameworks: [...frameworks].sort(),
        entryPoints: [...new Set(entryPoints)].sort(),
      };
    });
}

export async function analyzeJava(files: readonly JavaInputFile[]): Promise<StaticLanguageResult> {
  const javaInputs = files
    .map((file) => ({ ...file, path: normalizePath(file.path) }))
    .filter((file) => file.path.endsWith(".java"))
    .sort((left, right) => left.path.localeCompare(right.path));
  const metadata = files
    .map(metadataFromFile)
    .filter((entry): entry is ProjectMetadata => entry !== null);
  const parser = await createTreeSitterParser("java");
  const parsedFiles: string[] = [];
  const skipped: StaticLanguageResult["skipped"] = [];
  const symbols: UnifiedSymbol[] = [];
  const javaTypes: JavaType[] = [];
  const inheritanceReferences: JavaInheritanceReference[] = [];
  const importsByFile = new Map<string, JavaImport[]>();
  const packagesByFile = new Map<string, string>();
  const packageDirectories = new Map<string, Set<string>>();
  const springFiles = new Set<string>();
  const counts = EMPTY_COUNTS();
  const external: Record<ExternalKind, number> = { package: 0, builtin: 0, "outside-root": 0 };
  const unresolvedByReason: StaticLanguageResult["coverage"]["unresolvedByReason"] = {};

  try {
    for (const file of javaInputs) {
      const tree = parser.parse(file.content);
      if (!tree) {
        skipped.push({
          path: file.path,
          reason: "syntax-error",
          detail: "Tree-sitter did not produce a Java syntax tree.",
        });
        continue;
      }
      try {
        if (tree.rootNode.hasError) {
          skipped.push({
            path: file.path,
            reason: "syntax-error",
            detail: "Tree-sitter reported a Java syntax error.",
          });
          continue;
        }

        parsedFiles.push(file.path);
        const root = tree.rootNode;
        const packageNode = root.namedChildren.find((node) => node.type === "package_declaration");
        const packageName = packageNode ? identifiersIn(packageNode)[0] ?? "" : "";
        packagesByFile.set(file.path, packageName);
        const sourceBase = sourceBaseFromPath(file.path);
        const packagePath = packageName.replaceAll(".", "/");
        const fileDirectory = dirname(file.path);
        if (
          sourceBase &&
          packagePath &&
          fileDirectory.endsWith(`/${packagePath}`) &&
          isWithin(fileDirectory, sourceBase)
        ) {
          const directories = packageDirectories.get(packageName) ?? new Set<string>();
          directories.add(fileDirectory);
          packageDirectories.set(packageName, directories);
        }
        const fileImports: JavaImport[] = root.namedChildren
          .filter((node) => node.type === "import_declaration")
          .map((node) => {
            const text = node.text.replace(/^import\s+/, "").replace(/;\s*$/, "");
            const isStatic = text.startsWith("static ");
            const value = isStatic ? text.slice("static ".length).trim() : text;
            const wildcard = value.endsWith(".*");
            return {
              specifier: value,
              line: node.startPosition.row + 1,
              wildcard,
              static: isStatic,
            };
          });
        importsByFile.set(file.path, fileImports);
        if (fileImports.some((entry) => entry.specifier.startsWith("org.springframework."))) {
          springFiles.add(file.path);
        }

        const visit = (node: typeof root, owner: string | null): void => {
          if (
            node.type === "class_declaration" ||
            node.type === "interface_declaration" ||
            node.type === "enum_declaration" ||
            node.type === "record_declaration" ||
            node.type === "annotation_type_declaration"
          ) {
            const nameNode = node.childForFieldName("name");
            const name = nodeText(nameNode);
            if (name) {
              const qualifiedName = owner
                ? `${owner}.${name}`
                : packageName
                  ? `${packageName}.${name}`
                  : name;
              const kind =
                node.type === "enum_declaration"
                  ? "enum"
                  : node.type === "interface_declaration" || node.type === "annotation_type_declaration"
                    ? "interface"
                    : "class";
              symbols.push({
                name,
                qualifiedName,
                kind,
                language: "java",
                location: location(file.path, node.startPosition.row + 1, node.endPosition.row + 1),
                exported: isPublic(node),
                evidence: [node.text.split(/\r?\n/, 1)[0].trim()],
                filePath: file.path,
                signature: undefined,
                docComment: undefined,
                metadata: {},
              });
              javaTypes.push({ name, qualifiedName, file: file.path, packageName });
              for (const inheritance of node.namedChildren.filter((child) =>
                ["superclass", "super_interfaces", "extends_interfaces"].includes(child.type),
              )) {
                const typeNodes = inheritance.type === "superclass"
                  ? inheritance.namedChildren
                  : inheritance.namedChildren.flatMap((child) =>
                      child.type === "type_list" ? child.namedChildren : [child],
                    );
                for (const typeNode of typeNodes) {
                  const typeName = firstTypeName(typeNode.text);
                  if (!typeName) continue;
                  inheritanceReferences.push({
                    from: qualifiedName,
                    typeName,
                    file: file.path,
                    line: typeNode.startPosition.row + 1,
                    endLine: typeNode.endPosition.row + 1,
                    evidence: typeNode.text,
                  });
                }
              }
              const body = node.childForFieldName("body");
              if (body) {
                for (const member of body.namedChildren) {
                  if (member.type !== "method_declaration" && member.type !== "compact_constructor_declaration") continue;
                  const methodName = nodeText(member.childForFieldName("name"));
                  if (!methodName) continue;
                  const signature = member.text.split(/\r?\n/, 1)[0].trim();
                  const isMain =
                    methodName === "main" &&
                    /\bpublic\b/.test(signature) &&
                    /\bstatic\b/.test(signature) &&
                    /\bvoid\b/.test(signature);
                  symbols.push({
                    name: methodName,
                    qualifiedName: `${qualifiedName}.${methodName}`,
                    kind: "method",
                    language: "java",
                    location: location(file.path, member.startPosition.row + 1, member.endPosition.row + 1),
                    exported: isPublic(member),
                    evidence: isMain ? [signature, "public static void main"] : [signature],
                    filePath: file.path,
                    signature: undefined,
                    docComment: undefined,
                    metadata: {},
                  });
                }
                for (const member of body.namedChildren) {
                  if (
                    member.type === "class_declaration" ||
                    member.type === "interface_declaration" ||
                    member.type === "enum_declaration" ||
                    member.type === "record_declaration" ||
                    member.type === "annotation_type_declaration"
                  ) visit(member, qualifiedName);
                }
              }
              return;
            }
          }
          for (const child of node.namedChildren) visit(child, owner);
        };
        visit(root, null);
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }

  const typesByQualifiedName = new Map<string, JavaType[]>();
  for (const type of javaTypes) {
    const byQualifiedName = typesByQualifiedName.get(type.qualifiedName) ?? [];
    byQualifiedName.push(type);
    typesByQualifiedName.set(type.qualifiedName, byQualifiedName);
  }

  const edges: StaticLanguageResult["edges"] = [];
  const relationships: Relationship[] = [];
  const unresolvedReferences: UnifiedUnresolvedReference[] = [];
  const externalReferences: StaticLanguageResult["externalReferences"] = [];
  const unresolved = (from: string, specifier: string, line: number, reason: string): void => {
    unresolvedReferences.push({
      from,
      specifier,
      status: reason.includes("ambiguous") ? "ambiguous" : "possible",
      reason,
      location: location(from, line, null),
    });
    const key = reason.includes("ambiguous")
      ? "ambiguous-language-reference"
      : "language-module-not-found";
    unresolvedByReason[key] = (unresolvedByReason[key] ?? 0) + 1;
  };
  const importClassName = (entry: JavaImport): string => {
    if (!entry.static) return entry.specifier;
    return entry.wildcard
      ? entry.specifier.slice(0, -2)
      : entry.specifier.split(".").slice(0, -1).join(".");
  };
  const knownExternal = (specifier: string): ExternalKind =>
    /^(?:java|javax)\./.test(specifier) ? "builtin" : "package";

  for (const [file, imports] of importsByFile) {
    for (const entry of imports) {
      counts.seen += 1;
      const className = importClassName(entry);
      const candidates = entry.wildcard && !entry.static
        ? []
        : typesByQualifiedName.get(className) ?? [];
      const target = candidates.length === 1 ? candidates[0] : null;
      if (target) {
        counts.internal += 1;
        edges.push({
          source: file,
          target: target.file,
          kind: "import",
          typeOnly: false,
          specifier: entry.specifier,
          line: entry.line,
        });
      } else if (candidates.length > 1) {
        counts.unresolved += 1;
        unresolved(file, entry.specifier, entry.line, "ambiguous local type import");
      } else {
        const importPackage = entry.wildcard && !entry.static
          ? entry.specifier.slice(0, -2)
          : null;
        const sourceBase = sourceBaseFromPath(file);
        const packageDirs = importPackage
          ? [...(packageDirectories.get(importPackage) ?? [])].filter((path) =>
              sourceBase ? isWithin(path, sourceBase) : false,
            )
          : [];
        if (packageDirs.length === 1) {
          counts.internal += 1;
          relationships.push({
            from: file,
            to: packageDirs[0],
            fromKind: "file",
            toKind: "file",
            kind: "import",
            status: "resolved",
            language: "java",
            location: location(file, entry.line, null),
            evidence: entry.specifier,
            filePath: file,
            metadata: {},
          });
        } else if (packageDirs.length > 1) {
          counts.unresolved += 1;
          unresolved(file, entry.specifier, entry.line, "ambiguous local package import");
        } else {
          counts.external += 1;
          const externalKind = knownExternal(entry.specifier);
          external[externalKind] += 1;
          externalReferences.push({
            from: file,
            specifier: entry.specifier,
            line: entry.line,
            kind: externalKind,
          });
        }
      }
    }
  }

  const resolveType = (name: string, file: string): ResolvedType => {
    const packageName = packagesByFile.get(file) ?? "";
    if (name.includes(".")) {
      const direct = typesByQualifiedName.get(name) ?? [];
      if (direct.length === 1) return { status: "resolved", target: direct[0] };
      if (direct.length > 1) return { status: "ambiguous" };
    }

    const matchingImports = (importsByFile.get(file) ?? []).filter(
      (entry) => (!entry.wildcard || entry.static) && importClassName(entry).endsWith(`.${name}`),
    );
    if (matchingImports.length === 1) {
      const imported = importClassName(matchingImports[0]);
      const local = typesByQualifiedName.get(imported) ?? [];
      if (local.length === 1) return { status: "resolved", target: local[0] };
      if (local.length > 1) return { status: "ambiguous" };
      return { status: "external", external: knownExternal(imported) };
    }
    if (matchingImports.length > 1) return { status: "ambiguous" };

    const samePackageName = packageName ? `${packageName}.${name}` : name;
    const samePackage = typesByQualifiedName.get(samePackageName) ?? [];
    if (samePackage.length === 1) return { status: "resolved", target: samePackage[0] };
    if (samePackage.length > 1) return { status: "ambiguous" };

    const wildcardImports = (importsByFile.get(file) ?? []).filter((entry) => entry.wildcard);
    for (const entry of wildcardImports) {
      const imported = `${entry.specifier.slice(0, -2)}.${name}`;
      const local = typesByQualifiedName.get(imported) ?? [];
      if (local.length === 1) return { status: "resolved", target: local[0] };
      if (local.length > 1) return { status: "ambiguous" };
    }

    if (/^(?:java|javax)\./.test(name) || /^(?:Object|String|Class|Throwable|Exception|RuntimeException|Number|Boolean|Character|Byte|Short|Integer|Long|Float|Double|Void|Enum|Record)$/.test(name)) {
      return { status: "external", external: "builtin" };
    }
    if (wildcardImports.length > 0) return { status: "unresolved" };
    return { status: "unresolved" };
  };

  for (const reference of inheritanceReferences) {
    const resolved = resolveType(reference.typeName, reference.file);
    if (resolved.status === "resolved") {
      relationships.push({
        from: reference.from,
        to: resolved.target.qualifiedName,
        fromKind: "symbol",
        toKind: "symbol",
        kind: "inheritance",
        status: "resolved",
        language: "java",
        location: location(reference.file, reference.line, reference.endLine),
        evidence: reference.evidence,
        filePath: reference.file,
        metadata: {},
      });
    } else if (resolved.status === "external") {
      relationships.push({
        from: reference.from,
        to: null,
        fromKind: "symbol",
        toKind: "symbol",
        kind: "inheritance",
        status: "external",
        language: "java",
        location: location(reference.file, reference.line, reference.endLine),
        evidence: reference.evidence,
        filePath: reference.file,
        metadata: {},
      });
    } else {
      const ambiguous = resolved.status === "ambiguous";
      relationships.push({
        from: reference.from,
        to: null,
        fromKind: "symbol",
        toKind: "symbol",
        kind: "inheritance",
        status: ambiguous ? "ambiguous" : "unresolved",
        language: "java",
        location: location(reference.file, reference.line, reference.endLine),
        evidence: reference.evidence,
        filePath: reference.file,
        metadata: {},
      });
      unresolved(
        reference.from,
        reference.typeName,
        reference.line,
        ambiguous ? "ambiguous inheritance type" : "unresolved inheritance type",
      );
    }
  }

  const projectRecords = makeProjectRecords(parsedFiles, metadata, symbols, springFiles);
  return {
    language: "java",
    files: parsedFiles,
    skipped,
    edges,
    symbols,
    relationships,
    unresolvedReferences,
    externalReferences,
    packages: projectRecords,
    coverage: {
      imports: counts,
      external,
      unresolvedByReason,
    },
  };
}

export async function parseJava(
  root: string,
  candidates: readonly CandidateFile[],
): Promise<StaticLanguageResult> {
  const javaFiles: JavaInputFile[] = candidates
    .filter((candidate) => candidate.path.endsWith(".java"))
    .map((candidate) => ({ path: candidate.path, content: candidate.content }));
  return analyzeJava([...javaFiles, ...readJavaMetadata(root, javaFiles)]);
}

function readJavaMetadata(root: string, javaFiles: readonly JavaInputFile[]): JavaInputFile[] {
  const repositoryRoot = nativePath.resolve(root);
  const directories = new Set<string>(["."]);
  for (const file of javaFiles) {
    let directory = path.dirname(file.path);
    while (directory !== "." && directory !== ".." && !directory.startsWith("../")) {
      directories.add(directory);
      directory = path.dirname(directory);
    }
  }

  const metadata: JavaInputFile[] = [];
  for (const directory of directories) {
    for (const filename of JAVA_METADATA_FILES) {
      const relativePath = directory === "." ? filename : `${directory}/${filename}`;
      const absolutePath = nativePath.resolve(repositoryRoot, relativePath);
      const fromRoot = nativePath.relative(repositoryRoot, absolutePath);
      if (
        fromRoot === ".." ||
        fromRoot.startsWith(`..${nativePath.sep}`) ||
        nativePath.isAbsolute(fromRoot)
      ) continue;
      const content = readRegularFile(repositoryRoot, relativePath);
      if (content !== null) metadata.push({ path: relativePath, content });
    }
  }
  return metadata;
}

function readRegularFile(root: string, relativePath: string): string | null {
  const segments = relativePath.split("/");
  let filePath = root;
  for (const [index, segment] of segments.entries()) {
    filePath = nativePath.join(filePath, segment);
    let stat: Stats | undefined;
    try {
      stat = lstatSync(filePath, { throwIfNoEntry: false });
    } catch (error) {
      throw new Error(`Unable to inspect Java metadata path ${relativePath}: ${errorMessage(error)}`);
    }
    if (!stat) return null;
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing Java metadata path ${relativePath}: symlink component "${segment}" is not allowed.`);
    }
    const isFinalPath = index === segments.length - 1;
    if (isFinalPath ? !stat.isFile() : !stat.isDirectory()) return null;
  }

  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(`Unable to read Java metadata file ${relativePath}: ${errorMessage(error)}`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
