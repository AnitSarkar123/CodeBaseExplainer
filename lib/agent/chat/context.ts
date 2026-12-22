import { estimateTokens, type ChatMessage } from "../../ai/client.ts";

// Context-window management. The budget comes from the provider's
// `contextWindowBudget` (never `maxContextWindow`) minus room for the system
// prompt and the answer; the history that fits is kept whole, and what had to
// go is summarized once into a note instead of being forgotten silently.

export type HistoryWindow = {
  kept: ChatMessage[];
  dropped: ChatMessage[];
  /** Rough tokens the kept history costs. */
  tokens: number;
  /** True when something was cut and a summary should be produced. */
  needsSummary: boolean;
};

export function windowHistory(
  history: readonly ChatMessage[],
  budgetTokens: number,
): HistoryWindow {
  // Walk backwards, keeping the newest messages until the budget is spent.
  const kept: ChatMessage[] = [];
  let tokens = 0;
  let index = history.length - 1;
  while (index >= 0) {
    const cost = estimateTokens(history[index].content) + 8;
    if (tokens + cost > budgetTokens && kept.length > 0) break;
    kept.unshift(history[index]);
    tokens += cost;
    index--;
  }
  const dropped = history.slice(0, index + 1);
  // Only worth a summary call when something substantial left the window.
  const needsSummary = dropped.length > 0 && dropped.some((message) => message.role === "user" || message.role === "assistant");
  return { kept, dropped, tokens, needsSummary };
}

export function summarizeDropped(dropped: readonly ChatMessage[]): string {
  // Mechanical, model-free: labels and first lines, not prose. It keeps the
  // next run oriented without spending a call to say "the user asked about X".
  const lines: string[] = [];
  for (const message of dropped) {
    if (message.role === "tool") continue;
    const first = message.content.split("\n")[0].slice(0, 160);
    if (first === "") continue;
    lines.push(`${message.role}: ${first}`);
  }
  if (lines.length === 0) return "";
  return `Earlier in this conversation (summarized, full text trimmed): ${lines.slice(-10).join(" | ")}`;
}
