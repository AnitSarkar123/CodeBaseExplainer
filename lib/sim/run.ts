import { InputError } from "./templates/helpers.ts";
import { TEMPLATES } from "./templates/index.ts";
import type { InputValue, SimFrame, SimInput, SimulationSpec } from "./schema.ts";

// The browser-side simulation runner. Pure and deterministic: same inputs,
// same trace — no network, no clocks, no random numbers.

export type SimulationResult = {
  frames: SimFrame[];
  output: string;
  error: string | null;
  inputs: Record<string, InputValue>;
};

export function coerceInputs(defs: SimInput[], provided?: Partial<Record<string, InputValue>>): Record<string, InputValue> {
  const values: Record<string, InputValue> = {};
  for (const def of defs) {
    const raw = provided?.[def.id] ?? def.default;
    if (def.kind === "number") {
      let value = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(value)) value = typeof def.default === "number" ? def.default : 0;
      if (def.min !== undefined) value = Math.max(def.min, value);
      if (def.max !== undefined) value = Math.min(def.max, value);
      values[def.id] = value;
    } else if (def.kind === "select") {
      const options = def.options ?? [];
      const candidate = String(raw);
      values[def.id] = options.includes(candidate) ? candidate : String(def.default);
    } else if (def.kind === "toggle") {
      values[def.id] = raw === true || raw === "true";
    } else {
      values[def.id] = String(raw).slice(0, 200);
    }
  }
  return values;
}

export function runSimulation(spec: SimulationSpec, provided?: Partial<Record<string, InputValue>>): SimulationResult {
  const inputs = coerceInputs(spec.inputs, provided);
  const definition = TEMPLATES[spec.template];
  if (!definition) {
    const message = `Unknown simulation template "${String(spec.template)}".`;
    return { frames: [{ title: "Cannot run", narration: message, error: message, output: null }], output: "", error: message, inputs };
  }
  try {
    const result = definition.run(inputs, spec.params ?? {});
    return { frames: result.frames, output: result.output, error: null, inputs };
  } catch (error) {
    const message = error instanceof InputError ? error.message : "The simulation could not run with these inputs.";
    return {
      frames: [{ title: "Invalid input", narration: message, error: message, output: null }],
      output: "",
      error: message,
      inputs,
    };
  }
}
