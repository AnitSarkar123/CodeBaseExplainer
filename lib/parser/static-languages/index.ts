import type { CandidateFile } from "../walk.ts";
import { parseC } from "./c.ts";
import { parseCpp } from "./cpp.ts";
import { parseGo } from "./go.ts";
import { parseJava } from "./java.ts";
import { parseRust } from "./rust.ts";
import { getLanguageAdapter } from "../registry.ts";
import type { StaticLanguage, StaticLanguageResult } from "./types.ts";

const ADAPTERS: readonly [StaticLanguage, (root: string, files: readonly CandidateFile[]) => Promise<StaticLanguageResult>][] = [
  ["go", parseGo],
  ["rust", parseRust],
  ["java", parseJava],
  ["c", parseC],
  ["cpp", parseCpp],
];

export async function parseStaticLanguages(
  root: string,
  candidates: readonly CandidateFile[],
): Promise<StaticLanguageResult[]> {
  const results: StaticLanguageResult[] = [];
  for (const [language, parse] of ADAPTERS) {
    const languageFiles = candidates.filter((candidate) =>
      getLanguageAdapter(candidate.path)?.id === language,
    );
    if (languageFiles.length === 0) continue;
    const files = language === "cpp"
      ? candidates.filter((candidate) =>
          getLanguageAdapter(candidate.path)?.id === language || candidate.path.endsWith(".h"),
        )
      : languageFiles;
    results.push(await parse(root, files));
  }
  return results;
}
