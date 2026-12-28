import type { SimInput, SimTemplateId } from "../schema.ts";
import type { TemplateDef } from "./helpers.ts";
import { arraySearch, expression, graphBfs, recursion, sort, swapVars, treeTraversal } from "./algorithms.ts";
import { apiFlow, asyncChain, concurrency, dbTransaction, queueProcess } from "./systems.ts";
import { gradientDescent, matrixMultiply, softmax } from "./math.ts";

// The template registry. A simulation spec names one of these ids; the
// template is a pure function, so the result is always reproducible from the
// learner's inputs.

export const TEMPLATES: Record<SimTemplateId, TemplateDef> = {
  "array-search": {
    id: "array-search",
    title: "Search an array",
    description: "Linear or binary search over a fixed array, comparing one element per step.",
    run: arraySearch,
  },
  sort: {
    id: "sort",
    title: "Bubble sort",
    description: "Compare neighbouring values and swap them until the array is sorted.",
    run: sort,
  },
  recursion: {
    id: "recursion",
    title: "Recursion and the call stack",
    description: "factorial(n) pushed onto and popped from the call stack.",
    run: recursion,
  },
  "swap-vars": {
    id: "swap-vars",
    title: "Arguments, assignment and return",
    description: "swap(a, b) passes arguments, uses a temporary variable and returns.",
    run: swapVars,
  },
  expression: {
    id: "expression",
    title: "Evaluate an expression",
    description: "Parse an arithmetic expression and evaluate it in precedence order.",
    run: expression,
  },
  "graph-bfs": {
    id: "graph-bfs",
    title: "Breadth-first search",
    description: "Visit a graph level by level with a queue and a visited set.",
    run: graphBfs,
  },
  "tree-traversal": {
    id: "tree-traversal",
    title: "Tree traversal",
    description: "In-order, pre-order or post-order walk of a small binary tree.",
    run: treeTraversal,
  },
  "api-flow": {
    id: "api-flow",
    title: "API request lifecycle",
    description: "Request, auth, cache hit/miss, database and response.",
    run: apiFlow,
  },
  "db-transaction": {
    id: "db-transaction",
    title: "Database transaction",
    description: "BEGIN, update, constraint check, COMMIT or ROLLBACK.",
    run: dbTransaction,
  },
  "queue-process": {
    id: "queue-process",
    title: "Queue processing",
    description: "Publish jobs, claim, retry and dead-letter.",
    run: queueProcess,
  },
  concurrency: {
    id: "concurrency",
    title: "Concurrent workers",
    description: "A simplified scheduler handing tasks to several workers.",
    run: concurrency,
  },
  "async-chain": {
    id: "async-chain",
    title: "Asynchronous chain",
    description: "await fetch → parse → render, with a failure at a chosen stage.",
    run: asyncChain,
  },
  "matrix-multiply": {
    id: "matrix-multiply",
    title: "Matrix multiplication",
    description: "A 2×2 by 2×2 product, computed entry by entry.",
    run: matrixMultiply,
  },
  softmax: {
    id: "softmax",
    title: "Softmax with temperature",
    description: "Logits to probabilities, with a temperature control.",
    run: softmax,
  },
  "gradient-descent": {
    id: "gradient-descent",
    title: "Gradient descent",
    description: "Fit a single weight by gradient descent, one step per frame.",
    run: gradientDescent,
  },
};

/** Default inputs each template understands (used for generated specs). */
export const TEMPLATE_INPUTS: Record<SimTemplateId, SimInput[]> = {
  "array-search": [
    { id: "target", label: "Target value", kind: "number", default: 19, min: 0, max: 40, step: 1 },
    { id: "variant", label: "Algorithm", kind: "select", default: "linear", options: ["linear", "binary"] },
  ],
  sort: [{ id: "array", label: "Array (comma separated)", kind: "text", default: "5, 2, 9, 1, 6" }],
  recursion: [{ id: "n", label: "n", kind: "number", default: 5, min: 1, max: 8, step: 1 }],
  "swap-vars": [
    { id: "a", label: "a", kind: "number", default: 3, min: -20, max: 20, step: 1 },
    { id: "b", label: "b", kind: "number", default: 8, min: -20, max: 20, step: 1 },
  ],
  expression: [{ id: "expression", label: "Expression", kind: "text", default: "2 + 3 * (4 - 1)" }],
  "graph-bfs": [{ id: "start", label: "Start vertex", kind: "select", default: "A", options: ["A", "B", "C", "D", "E"] }],
  "tree-traversal": [{ id: "order", label: "Order", kind: "select", default: "in-order", options: ["in-order", "pre-order", "post-order"] }],
  "api-flow": [
    { id: "endpoint", label: "Endpoint", kind: "select", default: "GET /items", options: ["GET /items", "GET /admin"] },
    { id: "auth", label: "Signed in", kind: "toggle", default: false },
    { id: "cache", label: "Cache warm", kind: "toggle", default: true },
  ],
  "db-transaction": [
    { id: "balance", label: "Balance", kind: "number", default: 100, min: 0, max: 500, step: 10 },
    { id: "amount", label: "Amount to debit", kind: "number", default: 60, min: 0, max: 500, step: 10 },
  ],
  "queue-process": [
    { id: "jobs", label: "Jobs", kind: "number", default: 3, min: 1, max: 5, step: 1 },
    { id: "failJob", label: "Failing job (0 = none)", kind: "number", default: 2, min: 0, max: 5, step: 1 },
    { id: "maxAttempts", label: "Max attempts", kind: "number", default: 2, min: 1, max: 3, step: 1 },
  ],
  concurrency: [
    { id: "tasks", label: "Tasks", kind: "number", default: 4, min: 2, max: 6, step: 1 },
    { id: "workers", label: "Workers", kind: "number", default: 2, min: 1, max: 3, step: 1 },
  ],
  "async-chain": [{ id: "failAt", label: "Fail at stage", kind: "select", default: "none", options: ["none", "fetch", "parse", "render"] }],
  "matrix-multiply": [
    { id: "a", label: "A[0][0]", kind: "number", default: 1, min: -20, max: 20, step: 1 },
    { id: "b", label: "A[0][1]", kind: "number", default: 2, min: -20, max: 20, step: 1 },
    { id: "c", label: "A[1][0]", kind: "number", default: 3, min: -20, max: 20, step: 1 },
    { id: "d", label: "A[1][1]", kind: "number", default: 4, min: -20, max: 20, step: 1 },
    { id: "e", label: "B[0][0]", kind: "number", default: 5, min: -20, max: 20, step: 1 },
    { id: "f", label: "B[0][1]", kind: "number", default: 6, min: -20, max: 20, step: 1 },
    { id: "g", label: "B[1][0]", kind: "number", default: 7, min: -20, max: 20, step: 1 },
    { id: "h", label: "B[1][1]", kind: "number", default: 8, min: -20, max: 20, step: 1 },
  ],
  softmax: [
    { id: "temperature", label: "Temperature", kind: "number", default: 1, min: 0.1, max: 3, step: 0.1 },
    { id: "z1", label: "Logit z1", kind: "number", default: 2, min: -10, max: 10, step: 0.1 },
    { id: "z2", label: "Logit z2", kind: "number", default: 1, min: -10, max: 10, step: 0.1 },
    { id: "z3", label: "Logit z3", kind: "number", default: 0.1, min: -10, max: 10, step: 0.1 },
  ],
  "gradient-descent": [
    { id: "learningRate", label: "Learning rate", kind: "number", default: 0.1, min: 0.001, max: 1, step: 0.01 },
    { id: "steps", label: "Steps", kind: "number", default: 5, min: 1, max: 20, step: 1 },
    { id: "initialWeight", label: "Initial weight", kind: "number", default: 0, min: -2, max: 2, step: 0.1 },
  ],
};
