import type { LessonScene } from "../schema.ts";

// A simulation-driven sample scene: the frames come from the deterministic
// array-search template, so changing the target or algorithm re-runs the
// whole trace in the browser.

export const searchSimLesson: LessonScene = {
  version: 1,
  id: "array-search-sim",
  title: "Search an array interactively",
  module: "Simulations",
  summary: "Change the target value or switch between linear and binary search and watch every comparison.",
  minutes: 4,
  groups: [],
  nodes: [
    { id: "array", label: "array", component: "array", layout: { column: 0, row: 0 }, data: { items: [3, 7, 11, 15, 19, 23, 29] } },
    { id: "search", label: "search()", component: "function", layout: { column: 2, row: 0 } },
  ],
  edges: [],
  steps: [
    {
      id: "interactive",
      title: "Interactive search",
      body: "This scene is driven by the deterministic array-search simulation. Adjust the inputs to re-run it.",
      actions: [],
    },
  ],
  code: {
    path: "search.py",
    language: "python",
    source: "def search(array, target):\n    for i, value in enumerate(array):\n        if value == target:\n            return i\n    return -1\n",
  },
  simulation: {
    version: 1,
    template: "array-search",
    title: "Linear and binary search",
    provenance: "illustrative",
    note: "A deterministic trace over a fixed example array — not this repository's code.",
    inputs: [
      { id: "target", label: "Target value", kind: "number", default: 19, min: 0, max: 40, step: 1 },
      { id: "variant", label: "Algorithm", kind: "select", default: "linear", options: ["linear", "binary"] },
    ],
    params: { array: [3, 7, 11, 15, 19, 23, 29] },
    bind: { array: "array" },
  },
};
