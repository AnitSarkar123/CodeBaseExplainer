import type { SceneFrame } from "./engine.ts";
import type { LessonNode } from "./schema.ts";

// Pure accessibility helpers used by the player: keyboard mapping, aria
// labels and a spoken summary of the current scene frame.

export type PlaybackCommand =
  | "next"
  | "prev"
  | "toggle-play"
  | "replay"
  | "reset"
  | "fullscreen"
  | "search"
  | "zoom-in"
  | "zoom-out"
  | "fit";

export function shortcutFor(key: string): PlaybackCommand | null {
  switch (key) {
    case "ArrowRight":
      return "next";
    case "ArrowLeft":
      return "prev";
    case " ":
    case "Spacebar":
      return "toggle-play";
    case "r":
    case "R":
      return "replay";
    case "f":
    case "F":
      return "fullscreen";
    case "/":
      return "search";
    case "+":
    case "=":
      return "zoom-in";
    case "-":
    case "_":
      return "zoom-out";
    case "0":
      return "fit";
    default:
      return null;
  }
}

export function isTextEntry(target: { tagName?: string; isContentEditable?: boolean } | null | undefined): boolean {
  if (!target) return false;
  const tag = target.tagName ?? "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
}

export function nodeAriaLabel(node: LessonNode, active: boolean, state?: string): string {
  const parts = [node.label, node.component];
  if (state) parts.push(state);
  if (active) parts.push("active");
  return parts.join(", ");
}

/** One sentence describing the current frame, for an aria-live region. */
export function describeFrame(frame: SceneFrame, activeNames: Map<string, string>): string {
  const parts: string[] = [`Step ${frame.stepIndex + 1}: ${frame.step.title}`];
  const active = frame.activeNodes.map((id) => activeNames.get(id) ?? id);
  if (active.length > 0) parts.push(`active: ${active.join(", ")}`);
  if (frame.variables.length > 0) {
    parts.push(frame.variables.map((entry) => `${entry.name} = ${JSON.stringify(entry.value)}`).join(", "));
  }
  if (frame.stack.length > 0) parts.push(`call depth ${frame.stack.length}`);
  if (frame.assessment) parts.push("has a checkpoint question");
  return parts.join(". ");
}

export function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
