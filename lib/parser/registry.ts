import type { CandidateFile } from "./walk.ts";

export type LanguageId =
  | "typescript"
  | "javascript"
  | "python"
  | "go"
  | "rust"
  | "java"
  | "c"
  | "cpp"
  | "unknown";

export type StaticAnalysisEngine = "ts-morph" | "tree-sitter-wasm" | "line-static";

export type LanguageAdapter = {
  id: LanguageId;
  displayName: string;
  extensions: readonly string[];
  engine: StaticAnalysisEngine;
  detect(filePath: string): boolean;
};

export type FrameworkAdapterMetadata = {
  id: string;
  language: LanguageId;
  importNames: readonly string[];
};

const ADAPTERS: LanguageAdapter[] = [
  {
    id: "typescript",
    displayName: "TypeScript",
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    engine: "ts-morph",
    detect: (filePath) => [".ts", ".tsx", ".mts", ".cts"].some((extension) => filePath.endsWith(extension)),
  },
  {
    id: "javascript",
    displayName: "JavaScript",
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    engine: "ts-morph",
    detect: (filePath) => [".js", ".jsx", ".mjs", ".cjs"].some((extension) => filePath.endsWith(extension)),
  },
  {
    id: "python",
    displayName: "Python",
    extensions: [".py", ".pyi"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => filePath.endsWith(".py") || filePath.endsWith(".pyi"),
  },
  {
    id: "go",
    displayName: "Go",
    extensions: [".go"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => filePath.endsWith(".go"),
  },
  {
    id: "rust",
    displayName: "Rust",
    extensions: [".rs"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => filePath.endsWith(".rs"),
  },
  {
    id: "java",
    displayName: "Java",
    extensions: [".java"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => filePath.endsWith(".java"),
  },
  {
    id: "c",
    displayName: "C",
    extensions: [".c", ".h"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => [".c", ".h"].some((extension) => filePath.endsWith(extension)),
  },
  {
    id: "cpp",
    displayName: "C++",
    extensions: [".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"],
    engine: "tree-sitter-wasm",
    detect: (filePath) => [".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"].some((extension) => filePath.endsWith(extension)),
  },
];

export const FRAMEWORK_ADAPTERS: readonly FrameworkAdapterMetadata[] = [
  { id: "FastAPI", language: "python", importNames: ["fastapi"] },
  { id: "Flask", language: "python", importNames: ["flask"] },
  { id: "Django", language: "python", importNames: ["django"] },
  { id: "PyTorch", language: "python", importNames: ["torch"] },
  { id: "NumPy", language: "python", importNames: ["numpy"] },
  { id: "SciPy", language: "python", importNames: ["scipy"] },
  { id: "pandas", language: "python", importNames: ["pandas"] },
  { id: "scikit-learn", language: "python", importNames: ["sklearn", "scikit_learn"] },
  { id: "TensorFlow", language: "python", importNames: ["tensorflow"] },
  { id: "JAX", language: "python", importNames: ["jax", "jaxlib"] },
];

export function getLanguageAdapter(filePath: string): LanguageAdapter | null {
  return ADAPTERS.find((adapter) => adapter.detect(filePath)) ?? null;
}

export function detectLanguages(candidates: readonly CandidateFile[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const candidate of candidates) {
    const adapter = getLanguageAdapter(candidate.path);
    const language = adapter?.id ?? "unknown";
    counts[language] = (counts[language] ?? 0) + 1;
  }
  return counts;
}

export function listLanguageAdapters(): readonly LanguageAdapter[] {
  return ADAPTERS;
}

export function registerLanguageAdapter(adapter: LanguageAdapter): void {
  if (ADAPTERS.some((existing) => existing.id === adapter.id)) {
    throw new Error(`Language adapter already registered: ${adapter.id}`);
  }
  ADAPTERS.push(adapter);
}
