import type { SceneFrame } from "../lesson/engine.ts";
import type { LessonScene, LessonStep } from "../lesson/schema.ts";
import type { SimFrame, SimulationSpec } from "./schema.ts";

// Convert one simulation trace frame into the scene frame the renderer and
// the step panel already understand. Role names in the trace are mapped to
// scene ids through the spec's `bind`.

const EMPTY_STEP: LessonStep = { id: "sim-step", title: "", body: "", actions: [] };

function mapNodeStates(states: Record<string, string>, resolve: (role: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [role, state] of Object.entries(states)) out[resolve(role)] = state;
  return out;
}

export function simFrameToSceneFrame(
  lesson: LessonScene,
  spec: SimulationSpec,
  sim: SimFrame,
  index: number,
): SceneFrame {
  const bind = spec.bind ?? {};
  const resolve = (role: string): string => bind[role] ?? role;
  const activeEdges = (sim.activeEdges ?? []).map(resolve);
  const flows = activeEdges.map((edgeId) => ({ edgeId, progress: 0.5, packets: [0.5] }));
  const step: LessonStep = {
    ...EMPTY_STEP,
    id: `sim-${index}`,
    title: sim.title,
    body: sim.narration,
  };

  return {
    time: index,
    stepIndex: index,
    phase: 0,
    step,
    activeNodes: (sim.activeNodes ?? []).map(resolve),
    activeEdges,
    flows,
    nodeStates: mapNodeStates(sim.nodeStates ?? {}, resolve),
    variables: sim.variables ?? [],
    stack: sim.stack ?? [],
    object: sim.object ?? null,
    transform: null,
    branch: sim.branch ?? null,
    loop: sim.loop ?? null,
    source: sim.sourceLines && lesson.code ? { path: lesson.code.path, lines: sim.sourceLines } : null,
    notes: [],
    complexity: 99,
    assessment: null,
  };
}
