import type {
  TutorComparison,
  TutorExplanation,
  TutorQuestion,
  TutorQuestionsResult,
  TutorSource,
  TutorStyle,
  TutorTask,
} from "./schema.ts";

// Parsing and validation for the tutor agent's structured answers. Model
// output crosses a trust boundary: it is parsed, shape-checked, and every
// source path is verified against the analysed repository before the UI shows
// it. Nothing here trusts the model's word about what exists.

export function parseJsonLoose(content: string): unknown {
  const trimmed = content.trim();
  const unfenced = trimmed.startsWith("```")
    ? trimmed.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim()
    : trimmed;
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(unfenced.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
    throw new Error("the tutor response was not valid JSON");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const list: string[] = [];
  for (const item of value) {
    const str = text(item);
    if (str === null) return null;
    list.push(str);
  }
  return list;
}

function readLineRange(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [start, end] = value;
  if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 1 || (end as number) < (start as number)) return undefined;
  return [start as number, end as number];
}

function readSources(value: unknown): TutorSource[] {
  if (!Array.isArray(value)) return [];
  const sources: TutorSource[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const path = text(raw.path);
    if (path === null) continue;
    const source: TutorSource = { path };
    const lines = readLineRange(raw.lines);
    if (lines) source.lines = lines;
    const symbol = text(raw.symbol);
    if (symbol) source.symbol = symbol;
    sources.push(source);
  }
  return sources;
}

function readQuestion(raw: unknown, kind: TutorTask, index: number): { question: TutorQuestion | null; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(raw)) return { question: null, errors: [`question ${index} must be an object`] };
  const question = text(raw.question);
  const explanation = text(raw.explanation);
  const remediation = text(raw.remediation);
  const concept = text(raw.concept);
  if (!question) errors.push(`question ${index} needs a "question"`);
  if (!explanation) errors.push(`question ${index} needs an "explanation"`);
  if (!remediation) errors.push(`question ${index} needs a "remediation"`);
  if (!concept) errors.push(`question ${index} needs a "concept"`);

  const result: TutorQuestion = {
    id: text(raw.id) ?? `${kind}-${index + 1}`,
    kind: kind === "quiz" ? "quiz" : kind === "practice" ? "practice" : kind === "predict" ? "predict" : kind === "debug" ? "debug" : "navigation",
    question: question ?? "",
    explanation: explanation ?? "",
    remediation: remediation ?? "",
    concept: concept ?? "",
  };

  if (kind === "quiz") {
    const options = stringArray(raw.options);
    if (!options || options.length < 2 || options.length > 5) errors.push(`question ${index} needs 2 to 5 options`);
    else result.options = options;
    if (!Number.isInteger(raw.correct) || (raw.correct as number) < 0 || (result.options ? (raw.correct as number) >= result.options.length : false)) {
      errors.push(`question ${index} needs a correct option index`);
    } else {
      result.correct = raw.correct as number;
    }
  } else {
    const answer = text(raw.answer);
    if (!answer) errors.push(`question ${index} needs a model answer`);
    else result.answer = answer;
  }
  const source = readSources([raw.source])[0];
  if (source) result.source = source;
  return { question: result, errors };
}

export type TutorPayload =
  | Omit<TutorExplanation, "style">
  | Omit<TutorComparison, "kind">
  | Omit<TutorQuestionsResult, "kind" | "task">
  | { title: string; body: string; sources: TutorSource[] };

export type PayloadResult = { ok: true; payload: TutorPayload } | { ok: false; errors: string[] };

export function validateTutorPayload(raw: unknown, task: TutorTask): PayloadResult {
  if (!isRecord(raw)) return { ok: false, errors: ["the tutor output must be a JSON object"] };
  const title = text(raw.title) ?? "Tutor";
  const sources = readSources(raw.sources);

  if (task === "explain") {
    const body = text(raw.body);
    const keyPoints = stringArray(raw.keyPoints);
    const followUps = stringArray(raw.followUps ?? []);
    const errors: string[] = [];
    if (!body) errors.push("explain needs a body");
    if (!keyPoints) errors.push("explain needs keyPoints");
    if (!followUps) errors.push("followUps must be strings");
    if (errors.length > 0) return { ok: false, errors };
    return { ok: true, payload: { title, body: body as string, keyPoints: keyPoints as string[], sources, followUps: followUps as string[] } };
  }

  if (task === "compare") {
    const left = text(raw.left);
    const right = text(raw.right);
    const similarities = stringArray(raw.similarities);
    const differences = stringArray(raw.differences);
    const errors: string[] = [];
    if (!left) errors.push("compare needs a left concept");
    if (!right) errors.push("compare needs a right concept");
    if (!similarities) errors.push("compare needs similarities");
    if (!differences) errors.push("compare needs differences");
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      payload: { title, left: left as string, right: right as string, similarities: similarities as string[], differences: differences as string[], sources },
    };
  }

  if (!Array.isArray(raw.questions) || raw.questions.length === 0) {
    return { ok: false, errors: ["questions must be a non-empty array"] };
  }
  if (raw.questions.length > 5) return { ok: false, errors: ["at most 5 questions"] };
  const questions: TutorQuestion[] = [];
  const errors: string[] = [];
  raw.questions.forEach((entry, index) => {
    const parsed = readQuestion(entry, task, index);
    errors.push(...parsed.errors);
    if (parsed.question) questions.push(parsed.question);
  });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, payload: { title, questions, sources } };
}

/** Drop sources the repository does not contain — never show invented files. */
export function filterSources(sources: TutorSource[], knownFiles: ReadonlySet<string>): TutorSource[] {
  return sources.filter((source) => knownFiles.has(source.path));
}

export function filterPayloadSources(payload: TutorPayload, knownFiles: ReadonlySet<string>): TutorPayload {
  const next: TutorPayload = { ...payload, sources: filterSources(payload.sources, knownFiles) };
  if ("questions" in next && Array.isArray(next.questions)) {
    next.questions = next.questions.map((question) => {
      const source = question.source;
      if (source && !knownFiles.has(source.path)) {
        const { source: _dropped, ...rest } = question;
        void _dropped;
        return rest;
      }
      return question;
    });
  }
  return next;
}

export type { TutorStyle };
