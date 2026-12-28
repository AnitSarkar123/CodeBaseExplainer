"use client";

// Timeline transport for the Visual Learn player. Works in scene time (step
// units) so scrubbing, replay and speed all share one clock.

export const PLAYBACK_SPEEDS = [0.5, 1, 1.5, 2] as const;

const BUTTON = "rounded border border-line px-2 py-1 text-xs hover:bg-raised disabled:opacity-40 disabled:hover:bg-transparent";

export function PlayerTransport({
  stepIndex,
  stepCount,
  time,
  total,
  playing,
  speed,
  onPrev,
  onNext,
  onPlay,
  onPause,
  onReplay,
  onReset,
  onScrub,
  onSpeed,
  fullscreen,
  onToggleFullscreen,
}: {
  stepIndex: number;
  stepCount: number;
  time: number;
  total: number;
  playing: boolean;
  speed: number;
  onPrev: () => void;
  onNext: () => void;
  onPlay: () => void;
  onPause: () => void;
  onReplay: () => void;
  onReset: () => void;
  onScrub: (value: number) => void;
  onSpeed: (speed: number) => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  return (
    <div className="shrink-0 border-t border-line bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={BUTTON} onClick={onPrev} disabled={stepIndex === 0} title="Previous step (←)" aria-label="Previous step">
          ← Prev
        </button>
        {playing ? (
          <button type="button" className="rounded border border-accent bg-accent/10 px-2 py-1 text-xs text-accent hover:bg-accent/20" onClick={onPause} title="Pause (Space)" aria-label="Pause">
            ❚❚ Pause
          </button>
        ) : (
          <button type="button" className="rounded border border-accent px-2 py-1 text-xs text-accent hover:bg-raised" onClick={onPlay} title="Play (Space)" aria-label="Play">
            ▶ Play
          </button>
        )}
        <button type="button" className={BUTTON} onClick={onNext} disabled={stepIndex >= stepCount - 1} title="Next step (→)" aria-label="Next step">
          Next →
        </button>
        <button type="button" className={BUTTON} onClick={onReplay} title="Replay this step (R)" aria-label="Replay this step">
          ↺ Replay
        </button>
        <button type="button" className={BUTTON} onClick={onReset} title="Reset the lesson" aria-label="Reset lesson">
          ⟲ Reset
        </button>

        <label className="ml-auto flex items-center gap-1 font-mono text-[0.6875rem] text-fg-muted">
          speed
          <select
            value={speed}
            onChange={(event) => onSpeed(Number(event.target.value))}
            className="rounded border border-line bg-surface px-1 py-0.5 text-[0.6875rem] text-fg outline-none focus:border-accent"
            aria-label="Playback speed"
          >
            {PLAYBACK_SPEEDS.map((option) => (
              <option key={option} value={option}>
                {option}×
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={BUTTON}
          onClick={onToggleFullscreen}
          title="Fullscreen (F)"
          aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          aria-pressed={fullscreen}
        >
          {fullscreen ? "⤢ Exit" : "⤢ Fullscreen"}
        </button>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <span className="w-16 shrink-0 font-mono text-[0.6875rem] text-fg-muted">
          {stepIndex + 1} / {stepCount}
        </span>
        <input
          type="range"
          min={0}
          max={Math.max(1, total)}
          step={0.01}
          value={Math.min(total, Math.max(0, time))}
          onChange={(event) => onScrub(Number(event.target.value))}
          className="h-1.5 w-full flex-1 cursor-pointer accent-[var(--accent)]"
          aria-label="Lesson timeline"
          aria-valuetext={`Step ${stepIndex + 1} of ${stepCount}`}
          title="Scrub through the lesson"
        />
      </div>
    </div>
  );
}
