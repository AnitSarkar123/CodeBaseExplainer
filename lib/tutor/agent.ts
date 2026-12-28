import type { Db } from "../agent/context.ts";
import { runAgentToCompletion } from "../agent/chat/agent.ts";
import { buildTutorMessage, tutorSystemPrompt, type TutorContextData } from "./prompt.ts";
import type { TutorRequest, TutorResult } from "./schema.ts";
import { filterPayloadSources, parseJsonLoose, validateTutorPayload } from "./validate.ts";

// Runs the repository agent on a tutor task and returns the validated,
// source-checked payload. The agent's own tools retrieve the evidence, so the
// tutor can only talk about things it actually read.

const KNOWN_FILES_CAP = 5_000;

async function knownFiles(db: Db, analysisId: string): Promise<Set<string>> {
  const { data, error } = await db.from("files").select("path").eq("analysis_id", analysisId).limit(KNOWN_FILES_CAP);
  if (error) return new Set();
  return new Set((data ?? []).map((row) => row.path));
}

export async function runTutorAgent(db: Db, request: TutorRequest, data: TutorContextData): Promise<TutorResult> {
  const base = buildTutorMessage(request, data);
  const system = tutorSystemPrompt(request.task);

  const attempt = async (userMessage: string): Promise<string> => {
    const run = await runAgentToCompletion({ db, analysisId: request.analysisId, userMessage, system, maxSteps: 12 });
    return run.answer;
  };

  let answer = await attempt(base);
  let parsed: unknown;
  try {
    parsed = parseJsonLoose(answer);
  } catch {
    // One retry: the model sometimes reverts to prose; ask for the object alone.
    answer = await attempt(
      base + String.fromCharCode(10, 10) + "Your previous reply was not valid JSON. Reply with ONLY the JSON object described in the system message, no prose and no markdown fences.",
    );
    parsed = parseJsonLoose(answer);
  }

  const checked = validateTutorPayload(parsed, request.task);
  if (!checked.ok) {
    answer = await attempt(
      base +
        String.fromCharCode(10, 10) +
        "Your previous JSON did not match the required shape. Reply with ONLY the corrected JSON object. Problems: " +
        checked.errors.slice(0, 6).join("; "),
    );
    const retried = validateTutorPayload(parseJsonLoose(answer), request.task);
    if (!retried.ok) throw new Error("the tutor answer was malformed: " + retried.errors.slice(0, 4).join("; "));
    return finish(request, retried.payload, db, data);
  }

  return finish(request, checked.payload, db, data);
}

type ParsedPayload = Extract<ReturnType<typeof validateTutorPayload>, { ok: true }>["payload"];

async function finish(request: TutorRequest, payload: ParsedPayload, db: Db, data: TutorContextData): Promise<TutorResult> {
  void data;
  const files = await knownFiles(db, request.analysisId);
  const filtered = filterPayloadSources(payload, files);

  if (request.task === "explain" && "body" in filtered && "keyPoints" in filtered && "followUps" in filtered) {
    return {
      kind: "explanation",
      title: filtered.title,
      style: request.style ?? "standard",
      body: filtered.body,
      keyPoints: filtered.keyPoints,
      sources: filtered.sources,
      followUps: filtered.followUps,
    };
  }
  if (request.task === "compare" && "left" in filtered && "right" in filtered && "similarities" in filtered && "differences" in filtered) {
    return {
      kind: "comparison",
      title: filtered.title,
      left: filtered.left,
      right: filtered.right,
      similarities: filtered.similarities,
      differences: filtered.differences,
      sources: filtered.sources,
    };
  }
  if ("questions" in filtered) {
    return {
      kind: "questions",
      title: filtered.title,
      task: request.task as "quiz" | "practice" | "predict" | "debug" | "navigation",
      questions: filtered.questions,
      sources: filtered.sources,
    };
  }
  throw new Error("the tutor answer did not match the requested task");
}
