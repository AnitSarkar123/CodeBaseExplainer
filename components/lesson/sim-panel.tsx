"use client";

import type { InputValue, SimFrame, SimulationSpec } from "@/lib/sim/schema";
import { PROVENANCE_LABEL } from "@/lib/sim/schema";

// Interactive controls and readouts for a simulation-driven lesson: the
// provenance label, one control per input, the current formula/calculation
// and the final output. Changing any input re-runs the deterministic template
// in the browser and resets the trace.

export type SimView = {
  spec: SimulationSpec;
  values: Record<string, InputValue>;
  frame: SimFrame;
  output: string;
  error: string | null;
  onChange: (id: string, value: InputValue) => void;
};

const FIELD =
  "w-full rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.7rem] outline-none focus:border-accent";

export function SimPanel({ view }: { view: SimView }) {
  const { spec, values, frame, output, error, onChange } = view;

  return (
    <section className="mb-3 space-y-2 border-b border-line pb-3">
      <div className="rounded border border-line bg-surface px-2 py-1.5">
        <p className="font-mono text-[0.6rem] uppercase tracking-wider text-fg-muted">Interactive simulation</p>
        <p className="mt-0.5 text-[0.65rem] leading-relaxed text-fg-muted">{PROVENANCE_LABEL[spec.provenance]}</p>
        {spec.note && <p className="mt-0.5 text-[0.65rem] leading-relaxed text-fg-muted">{spec.note}</p>}
      </div>

      {spec.inputs.length > 0 && (
        <div className="space-y-1.5">
          {spec.inputs.map((input) => {
            const value = values[input.id] ?? input.default;
            if (input.kind === "toggle") {
              return (
                <label key={input.id} className="flex items-center gap-1.5 text-[0.7rem]">
                  <input
                    type="checkbox"
                    checked={value === true}
                    onChange={(event) => onChange(input.id, event.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>{input.label}</span>
                </label>
              );
            }
            if (input.kind === "select") {
              return (
                <label key={input.id} className="block text-[0.7rem]">
                  <span className="font-mono text-fg-muted">{input.label}</span>
                  <select
                    value={String(value)}
                    onChange={(event) => onChange(input.id, event.target.value)}
                    aria-label={input.label}
                    className={`${FIELD} mt-0.5`}
                  >
                    {(input.options ?? []).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
              );
            }
            if (input.kind === "text") {
              return (
                <label key={input.id} className="block text-[0.7rem]">
                  <span className="font-mono text-fg-muted">{input.label}</span>
                  <input
                    type="text"
                    value={String(value)}
                    placeholder={input.placeholder}
                    onChange={(event) => onChange(input.id, event.target.value)}
                    aria-label={input.label}
                    className={`${FIELD} mt-0.5`}
                  />
                </label>
              );
            }
            return (
              <label key={input.id} className="block text-[0.7rem]">
                <span className="flex justify-between gap-2 font-mono text-fg-muted">
                  <span className="truncate">{input.label}</span>
                  <span className="text-fg">{String(value)}</span>
                </span>
                {input.min !== undefined && input.max !== undefined ? (
                  <input
                    type="range"
                    min={input.min}
                    max={input.max}
                    step={input.step ?? 1}
                    value={Number(value)}
                    onChange={(event) => onChange(input.id, Number(event.target.value))}
                    aria-label={input.label}
                    className="mt-0.5 h-1.5 w-full cursor-pointer accent-[var(--accent)]"
                  />
                ) : (
                  <input
                    type="number"
                    step={input.step ?? 1}
                    value={Number(value)}
                    onChange={(event) => onChange(input.id, Number(event.target.value))}
                    aria-label={input.label}
                    className={`${FIELD} mt-0.5`}
                  />
                )}
              </label>
            );
          })}
        </div>
      )}

      {error && (
        <p role="alert" className="text-[0.7rem] leading-relaxed text-fg">
          {error}
        </p>
      )}
      {frame.formula && (
        <p className="rounded border border-line bg-surface px-2 py-1 font-mono text-[0.75rem]">{frame.formula}</p>
      )}
      {frame.calculation && <p className="font-mono text-[0.7rem] text-fg-muted">{frame.calculation}</p>}
      {frame.output !== null && frame.output !== undefined && (
        <p className="font-mono text-[0.75rem] text-accent">output: {frame.output}</p>
      )}
      {output === "" && !error && null}
    </section>
  );
}
