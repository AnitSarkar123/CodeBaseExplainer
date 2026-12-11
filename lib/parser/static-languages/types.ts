import type {
  Edge,
  ExternalKind,
  PackageRecord,
  Relationship,
  SkippedFile,
  StatusCounts,
  UnifiedSymbol,
  UnifiedUnresolvedReference,
} from "../types.ts";

export type StaticLanguage = "go" | "rust" | "java" | "c" | "cpp";

export type StaticLanguageResult = {
  language: StaticLanguage;
  files: string[];
  skipped: SkippedFile[];
  edges: Edge[];
  symbols: UnifiedSymbol[];
  relationships: Relationship[];
  unresolvedReferences: UnifiedUnresolvedReference[];
  externalReferences: {
    from: string;
    specifier: string;
    line: number;
    kind: ExternalKind;
  }[];
  packages: PackageRecord[];
  coverage: {
    imports: StatusCounts;
    external: Record<ExternalKind, number>;
    unresolvedByReason: Partial<Record<
      "language-module-not-found" | "ambiguous-language-reference" | "unresolved-include",
      number
    >>;
  };
};
