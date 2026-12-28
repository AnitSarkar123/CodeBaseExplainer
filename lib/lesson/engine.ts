import type {
  JsonValue,
  LessonAction,
  LessonAssessment,
  LessonScene,
  LessonStep,
  StackFrame,
} from "./schema.ts";

// The playback engine: a pure function from (lesson, time) to the scene state.
// Every visual — active nodes, flowing edges, packet positions, variables,
// stack frames, source lines, narration — is derived from the time value, so
// pause, seek, speed and replay can never drift out of sync.

export type LessonTimeline = {
  starts: number[];
  durations: number[];
  /** Total duration in step units. */
  total: number;
};

export type StepPosition = { index: number; phase: number };

export type FlowFrame = {
  edgeId: string;
  label?: string;
  /** 0..1 within the action's active window. */
  progress: number;
  /** Packet positions, 0..1 along the edge. */
  packets: number[];
};

export type SceneFrame = {
  time: number;
  stepIndex: number;
  phase: number;
  step: LessonStep;
  activeNodes: string[];
  activeEdges: string[];
  flows: FlowFrame[];
  nodeStates: Record<string, string>;
  variables: Array<{ name: string; value: JsonValue }>;
  stack: StackFrame[];
  object: { title: string; fields: Array<{ name: string; value: JsonValue; type?: string }> } | null;
  transform: { description: string; input: JsonValue; output: JsonValue } | null;
  branch: { condition: string; taken: boolean } | null;
  loop: { iteration: number; of?: number; label?: string } | null;
  source: { path: string; lines: [number, number] } | null;
  notes: string[];
  /** Progressive complexity level: nodes with a higher complexity stay hidden. */
  complexity: number;
  assessment: LessonAssessment | null;
};

export type FrameOptions = {
  reducedMotion?: boolean;
};

const EPSILON = 1e-9;

export function buildTimeline(lesson: LessonScene): LessonTimeline {
  const starts: number[] = [];
  const durations: number[] = [];
  let total = 0;
  for (const step of lesson.steps) {
    const duration = step.duration !== undefined && step.duration > 0 ? step.duration : 1;
    starts.push(total);
    durations.push(duration);
    total += duration;
  }
  return { starts, durations, total };
}

export function positionAt(timeline: LessonTimeline, time: number): StepPosition {
  const clamped = Math.min(Math.max(time, 0), timeline.total);
  let index = 0;
  for (let i = 0; i < timeline.starts.length; i++) {
    if (clamped + EPSILON >= timeline.starts[i]) index = i;
  }
  const start = timeline.starts[index];
  const duration = timeline.durations[index];
  const phase = duration > 0 ? Math.min(1, Math.max(0, (clamped - start) / duration)) : 0;
  return { index, phase };
}

export function interpolate(text: string, params: Record<string, number>): string {
  return text.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

function windowOf(action: AnimatedAction): { start: number; end: number } {
  const start = action.at;
  const end = action.at + (action.duration ?? Math.max(0, 1 - action.at));
  return { start, end: Math.max(start, end) };
}

type AnimatedAction = Extract<LessonAction, { at: number }>;

type TimedEvent = { abs: number; order: number; step: number; action: LessonAction };

function timedEvents(lesson: LessonScene, timeline: LessonTimeline): TimedEvent[] {
  const events: TimedEvent[] = [];
  let order = 0;
  lesson.steps.forEach((step, stepIndex) => {
    for (const action of step.actions) {
      events.push({
        abs: timeline.starts[stepIndex] + action.at * timeline.durations[stepIndex],
        order: order++,
        step: stepIndex,
        action,
      });
    }
  });
  events.sort((a, b) => a.abs - b.abs || a.order - b.order);
  return events;
}

function packetsFor(count: number, progress: number, reducedMotion: boolean): number[] {
  if (reducedMotion) return [0.6];
  const n = Math.max(1, Math.min(12, Math.round(count)));
  const positions: number[] = [];
  for (let i = 0; i < n; i++) positions.push((progress + i / n) % 1);
  return positions;
}

export function frameAt(lesson: LessonScene, time: number, options: FrameOptions = {}): SceneFrame {
  const timeline = buildTimeline(lesson);
  const clamped = Math.min(Math.max(time, 0), timeline.total);
  const { index: stepIndex, phase } = positionAt(timeline, clamped);
  const step = lesson.steps[stepIndex];
  const reducedMotion = options.reducedMotion === true;

  const variables = new Map<string, JsonValue>();
  const stack: StackFrame[] = [];
  const nodeStates: Record<string, string> = {};
  for (const node of lesson.nodes) if (node.state !== undefined) nodeStates[node.id] = node.state;

  // Persistent state: every state-changing action that has already happened.
  for (const event of timedEvents(lesson, timeline)) {
    if (event.abs > clamped + EPSILON) break;
    const action = event.action;
    switch (action.kind) {
      case "variable":
        variables.set(action.name, action.value);
        break;
      case "stack":
        if (action.op === "push" && action.frame) stack.push(action.frame);
        else if (action.op === "pop") stack.pop();
        break;
      case "state":
        nodeStates[action.node] = action.state;
        break;
      default:
        break;
    }
  }

  // Time-windowed state comes from the current step only.
  const activeNodes = new Set<string>();
  const activeEdges = new Set<string>();
  const flows: FlowFrame[] = [];
  const notes: string[] = [];
  let object: SceneFrame["object"] = null;
  let transform: SceneFrame["transform"] = null;
  let branch: SceneFrame["branch"] = null;
  let loop: SceneFrame["loop"] = null;
  let source: SceneFrame["source"] = step.source ?? null;

  const ordered = [...step.actions].sort((a, b) => a.at - b.at);
  for (const action of ordered) {
    if (action.at > phase + EPSILON) continue;
    switch (action.kind) {
      case "highlight": {
        const { start, end } = windowOf(action);
        if (phase + EPSILON >= start && phase < end + EPSILON) for (const id of action.nodes) activeNodes.add(id);
        break;
      }
      case "flow": {
        const { start, end } = windowOf(action);
        if (phase + EPSILON < start || phase > end + EPSILON) break;
        const progress = end > start ? Math.min(1, Math.max(0, (phase - start) / (end - start))) : 1;
        const packets = packetsFor(action.packets ?? 1, progress, reducedMotion);
        for (const edgeId of action.edges) {
          activeEdges.add(edgeId);
          flows.push({ edgeId, label: action.label, progress, packets });
        }
        break;
      }
      case "object":
        object = { title: action.title, fields: action.fields };
        break;
      case "transform":
        transform = { description: action.description, input: action.input, output: action.output };
        break;
      case "branch":
        branch = { condition: action.condition, taken: action.taken };
        break;
      case "loop":
        loop = { iteration: action.iteration, of: action.of, label: action.label };
        break;
      case "source":
        source = { path: action.path, lines: action.lines };
        break;
      case "text":
        notes.push(action.text);
        break;
      default:
        break;
    }
  }

  // Conditional branches: an edge marked for the taken branch is emphasised.
  for (const edge of lesson.edges) {
    if (branch && edge.branch !== undefined && String(branch.taken) === edge.branch) activeEdges.add(edge.id);
  }

  const complexity = Math.max(0, stepIndex + 1);

  return {
    time: clamped,
    stepIndex,
    phase,
    step,
    activeNodes: [...activeNodes],
    activeEdges: [...activeEdges],
    flows,
    nodeStates,
    variables: [...variables.entries()].map(([name, value]) => ({ name, value })),
    stack: [...stack],
    object,
    transform,
    branch,
    loop,
    source,
    notes,
    complexity,
    assessment: step.assessment ?? null,
  };
}

/** A node hides until the scene's progressive complexity level reaches it. */
export function isNodeVisible(node: { complexity?: number }, frame: SceneFrame): boolean {
  return node.complexity === undefined || node.complexity <= frame.complexity;
}

/** The frame's total duration: used by the transport bar for scrubbing. */
export function totalDuration(lesson: LessonScene): number {
  return buildTimeline(lesson).total;
}
