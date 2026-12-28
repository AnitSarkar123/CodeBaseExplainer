import type { LessonScene } from "../schema.ts";

// Sample scene: recursion with a visible call stack.

const code = `def fact(n):
    if n <= 1:
        return 1
    return n * fact(n - 1)`;

export const recursionLesson: LessonScene = {
  version: 1,
  id: "recursion",
  title: "Recursion and the call stack",
  module: "Algorithms",
  summary: "Watch fact(3) call itself down to the base case and unwind, one stack frame at a time.",
  minutes: 4,
  code: { path: "fact.py", language: "python", source: code },
  groups: [],
  nodes: [
    { id: "call", label: "fact(n)", component: "function", detail: "The recursive function. Each call pushes a frame.", layout: { column: 0, row: 0 } },
    { id: "base", label: "n <= 1 ?", component: "function", detail: "The base case: stop without recursing.", layout: { column: 2, row: -1 } },
    { id: "mul", label: "n * fact(n - 1)", component: "function", detail: "Recursive case: call yourself with n - 1, then multiply.", layout: { column: 2, row: 1 } },
    { id: "result", label: "Result", component: "class", detail: "The final value after unwinding.", layout: { column: 4, row: 0 } },
  ],
  edges: [
    { id: "c-base", from: "call", to: "base", label: "check", kind: "control" },
    { id: "base-call", from: "base", to: "call", label: "n > 1", kind: "call", branch: "false", condition: "n > 1" },
    { id: "base-mul", from: "base", to: "mul", label: "n <= 1", kind: "control", branch: "true", condition: "n <= 1" },
    { id: "mul-call", from: "mul", to: "call", label: "fact(n - 1)", kind: "call" },
    { id: "call-result", from: "call", to: "result", label: "return", kind: "return" },
  ],
  steps: [
    {
      id: "first-call",
      title: "fact(3) is called",
      body: "The caller invokes fact with n = 3. A stack frame is created to hold this call's own n.",
      insight: "Each call has its own copy of n. The stack remembers whose turn it is.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["call"] },
        { kind: "stack", at: 0.1, op: "push", frame: { name: "fact", args: [3], line: 1 } },
        { kind: "variable", at: 0.15, name: "n", value: 3 },
        { kind: "source", at: 0.2, path: "fact.py", lines: [1, 1] },
      ],
      source: { path: "fact.py", lines: [1, 1] },
    },
    {
      id: "not-base",
      title: "n = 3 is not the base case",
      body: "The check n <= 1 is false, so the function takes the recursive branch.",
      insight: "The branch condition decides whether the stack grows or the recursion stops.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["base"] },
        { kind: "flow", at: 0.1, duration: 0.4, edges: ["c-base"], packets: 1, label: "check" },
        { kind: "branch", at: 0.5, condition: "n <= 1", taken: false },
        { kind: "loop", at: 0.5, iteration: 1, of: 3, label: "call depth" },
        { kind: "source", at: 0.5, path: "fact.py", lines: [2, 2] },
      ],
      source: { path: "fact.py", lines: [2, 2] },
    },
    {
      id: "recurse",
      title: "The function calls itself with n - 1",
      body: "fact(3) calls fact(2). A second frame is pushed on top of the first — the first one waits here.",
      insight: "The paused frame keeps its own n so it can multiply when the deeper call returns.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["mul", "call"] },
        { kind: "flow", at: 0.05, duration: 0.3, edges: ["base-call"], packets: 1, label: "n > 1" },
        { kind: "flow", at: 0.35, duration: 0.5, edges: ["mul-call"], packets: 2, label: "fact(2)" },
        { kind: "stack", at: 0.5, op: "push", frame: { name: "fact", args: [2], line: 4 } },
        { kind: "variable", at: 0.55, name: "n", value: 2 },
        { kind: "source", at: 0.55, path: "fact.py", lines: [4, 4] },
      ],
      source: { path: "fact.py", lines: [4, 4] },
    },
    {
      id: "deeper",
      title: "One level deeper: fact(1) hits the base case",
      body: "fact(2) calls fact(1). Now n <= 1 is true, so this call returns 1 without recursing.",
      insight: "The base case is what stops the stack from growing forever.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["call", "base"] },
        { kind: "stack", at: 0.2, op: "push", frame: { name: "fact", args: [1], line: 2 } },
        { kind: "variable", at: 0.25, name: "n", value: 1 },
        { kind: "branch", at: 0.5, condition: "n <= 1", taken: true },
        { kind: "flow", at: 0.55, duration: 0.4, edges: ["base-mul"], packets: 1, label: "return 1" },
        { kind: "stack", at: 0.8, op: "pop" },
        { kind: "variable", at: 0.85, name: "return", value: 1 },
      ],
      source: { path: "fact.py", lines: [3, 3] },
      assessment: {
        question: "Why does fact(1) not call itself again?",
        options: ["The stack is full", "n <= 1 is true, so the base case returns 1", "Python stops recursion at depth 1"],
        correct: 1,
        explanation: "The base-case check short-circuits before the recursive call.",
      },
    },
    {
      id: "unwind",
      title: "The stack unwinds, multiplying on the way out",
      body: "fact(2) receives 1, multiplies by its own n = 2 and returns 2. fact(3) receives 2, multiplies by 3 and returns 6.",
      insight: "The multiplication happens after the deeper call returns — that is what the paused frames were waiting for.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["mul", "call", "result"] },
        { kind: "stack", at: 0.1, op: "pop" },
        { kind: "variable", at: 0.2, name: "return", value: 2 },
        { kind: "stack", at: 0.35, op: "pop" },
        { kind: "variable", at: 0.45, name: "return", value: 6 },
        { kind: "transform", at: 0.6, description: "2 * 3 = 6", input: [2, 3], output: 6 },
        { kind: "flow", at: 0.6, duration: 0.35, edges: ["call-result"], packets: 1, label: "6" },
        { kind: "object", at: 0.7, title: "fact(3)", fields: [{ name: "n", value: 3, type: "int" }, { name: "returns", value: 6, type: "int" }] },
      ],
    },
  ],
};
