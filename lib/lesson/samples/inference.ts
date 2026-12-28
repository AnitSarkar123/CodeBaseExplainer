import type { LessonScene } from "../schema.ts";

// Sample scene: one forward pass through a tiny classifier — tensors,
// matrices, softmax and the final prediction.

const code = `def predict(x, W):
    z = matmul(x, W)          # logits
    p = softmax(z / T)        # probabilities
    label = argmax(p)
    return label, p`;

export const inferenceLesson: LessonScene = {
  version: 1,
  id: "ml-inference",
  title: "Machine learning inference",
  module: "Machine learning",
  summary: "A single forward pass: a tensor is multiplied by weights, turned into probabilities and reduced to a prediction.",
  minutes: 5,
  code: { path: "predict.py", language: "python", source: code },
  parameters: [{ id: "temperature", label: "Softmax temperature", value: 1, min: 0.5, max: 2, step: 0.1 }],
  groups: [],
  nodes: [
    { id: "input", label: "input x", component: "tensor", detail: "One example: three features as a 1×3 tensor.", layout: { column: 0, row: 0 }, data: { dims: [1, 3], values: [0.2, 0.5, 0.1] } },
    { id: "weights", label: "weights W", component: "matrix", detail: "A 3×2 weight matrix learned during training.", layout: { column: 0, row: 1.6 }, complexity: 2, data: { rows: [[0.9, -0.2], [0.1, 0.7], [-0.4, 0.3]] } },
    { id: "model", label: "matmul(x, W)", component: "function", detail: "Multiplies the input tensor by the weight matrix.", layout: { column: 2, row: 0 } },
    { id: "logits", label: "logits z", component: "array", detail: "Raw scores, one per class.", layout: { column: 4, row: -1 }, complexity: 3, data: { items: [0.39, 0.34] } },
    { id: "softmax", label: "softmax(z / T)", component: "function", detail: "Turns the scores into probabilities that sum to 1.", layout: { column: 4, row: 1 }, complexity: 4 },
    { id: "prediction", label: "Prediction", component: "class", detail: "The highest-probability class.", layout: { column: 6, row: 0 }, complexity: 5 },
  ],
  edges: [
    { id: "x-m", from: "input", to: "model", label: "x", kind: "data" },
    { id: "w-m", from: "weights", to: "model", label: "W", kind: "data" },
    { id: "m-z", from: "model", to: "logits", label: "z = xW", kind: "data" },
    { id: "z-s", from: "logits", to: "softmax", label: "z / T", kind: "data" },
    { id: "s-p", from: "softmax", to: "prediction", label: "argmax", kind: "data", branch: "true" },
  ],
  steps: [
    {
      id: "tensor",
      title: "The input arrives as a tensor",
      body: "One example is represented as a 1×3 tensor: three numbers describing it.",
      insight: "A tensor is just a shaped array — its dimensions tell the model what operations are legal.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["input"] },
        { kind: "object", at: 0.1, title: "tensor x", fields: [{ name: "shape", value: [1, 3], type: "int[]" }, { name: "values", value: [0.2, 0.5, 0.1], type: "float[]" }] },
        { kind: "variable", at: 0.3, name: "x", value: [0.2, 0.5, 0.1] },
        { kind: "source", at: 0.2, path: "predict.py", lines: [1, 1] },
      ],
      source: { path: "predict.py", lines: [1, 1] },
    },
    {
      id: "weights",
      title: "The weights are a matrix",
      body: "The model's learned weights are a 3×2 matrix. Each column will become the score for one class.",
      insight: "Matrix multiplication is how every input feature contributes to every class score.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["weights"] },
        { kind: "object", at: 0.1, title: "matrix W", fields: [{ name: "shape", value: [3, 2], type: "int[]" }, { name: "dtype", value: "float32", type: "str" }] },
        { kind: "variable", at: 0.3, name: "W.rows", value: [[0.9, -0.2], [0.1, 0.7], [-0.4, 0.3]] },
        { kind: "source", at: 0.2, path: "predict.py", lines: [2, 2] },
      ],
      source: { path: "predict.py", lines: [2, 2] },
    },
    {
      id: "matmul",
      title: "Multiply the tensor by the weights",
      body: "x (1×3) times W (3×2) gives a 1×2 tensor of logits — one raw score per class.",
      insight: "The shapes line up: the shared inner dimension (3) disappears in the result.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["input", "weights", "model"] },
        { kind: "flow", at: 0.1, duration: 0.35, edges: ["x-m"], packets: 1, label: "x" },
        { kind: "flow", at: 0.2, duration: 0.35, edges: ["w-m"], packets: 1, label: "W" },
        { kind: "transform", at: 0.5, description: "1×3 · 3×2 → 1×2", input: { x: [0.2, 0.5, 0.1], W: [3, 2] }, output: [0.39, 0.34] },
        { kind: "flow", at: 0.55, duration: 0.35, edges: ["m-z"], packets: 2, label: "z" },
        { kind: "state", at: 0.6, node: "logits", state: "2 scores" },
        { kind: "source", at: 0.5, path: "predict.py", lines: [2, 2] },
      ],
      source: { path: "predict.py", lines: [2, 2] },
    },
    {
      id: "softmax",
      title: "Softmax turns scores into probabilities",
      body: "Dividing by the temperature {{temperature}} scales the scores, and softmax exponentiates them so they sum to 1.",
      insight: "A lower temperature sharpens the distribution; a higher one spreads it out. The order of the classes does not change.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["logits", "softmax"] },
        { kind: "flow", at: 0.1, duration: 0.35, edges: ["z-s"], packets: 2, label: "z / T" },
        { kind: "transform", at: 0.45, description: "softmax([0.39, 0.34])", input: [0.39, 0.34], output: [0.512, 0.488] },
        { kind: "variable", at: 0.5, name: "p", value: [0.512, 0.488] },
        { kind: "object", at: 0.65, title: "probabilities", fields: [{ name: "class 0", value: 0.512, type: "float" }, { name: "class 1", value: 0.488, type: "float" }, { name: "sum", value: 1, type: "float" }] },
        { kind: "source", at: 0.4, path: "predict.py", lines: [3, 3] },
      ],
      source: { path: "predict.py", lines: [3, 3] },
    },
    {
      id: "argmax",
      title: "Pick the highest probability",
      body: "Class 0 has the higher probability, so the model predicts class 0.",
      insight: "Inference ends with a reduction: the largest probability and its index.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["softmax", "prediction"] },
        { kind: "branch", at: 0.15, condition: "p[0] > p[1]", taken: true },
        { kind: "flow", at: 0.2, duration: 0.4, edges: ["s-p"], packets: 1, label: "argmax" },
        { kind: "state", at: 0.5, node: "prediction", state: "class 0" },
        { kind: "object", at: 0.55, title: "prediction", fields: [{ name: "label", value: 0, type: "int" }, { name: "confidence", value: 0.512, type: "float" }] },
        { kind: "source", at: 0.45, path: "predict.py", lines: [4, 5] },
      ],
      assessment: {
        question: "What changes if you double the softmax temperature?",
        options: ["The predicted class flips", "The probabilities become less extreme but the order stays", "The logits are recomputed from the weights"],
        correct: 1,
        explanation: "Temperature scales the logits before softmax; it flattens the distribution but preserves the ordering of the logits.",
      },
    },
  ],
};
