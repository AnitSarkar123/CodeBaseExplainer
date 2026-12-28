import type { SimFrame } from "../schema.ts";
import { InputError, finish, fmt, num, type TemplateFn } from "./helpers.ts";

// Deterministic mathematics templates: matrix multiplication, softmax and a
// one-parameter gradient descent. Formula text is assembled from the inputs,
// so the derivation always matches the current values.

export const matrixMultiply: TemplateFn = (inputs) => {
  const a = num(inputs, "a", 1);
  const b = num(inputs, "b", 2);
  const c = num(inputs, "c", 3);
  const d = num(inputs, "d", 4);
  const e = num(inputs, "e", 5);
  const f = num(inputs, "f", 6);
  const g = num(inputs, "g", 7);
  const h = num(inputs, "h", 8);

  const a00 = a * e + b * g;
  const a01 = a * f + b * h;
  const a10 = c * e + d * g;
  const a11 = c * f + d * h;

  const frames: SimFrame[] = [
    {
      title: "Two 2×2 matrices",
      narration: "Matrix multiplication takes each row of A and dots it with each column of B. The result has the same number of rows as A and columns as B.",
      activeNodes: ["a", "b"],
      formula: "C[i][j] = Σ A[i][k] × B[k][j]",
      variables: [
        { name: "A[0]", value: [a, b] },
        { name: "A[1]", value: [c, d] },
        { name: "B[0]", value: [e, f] },
        { name: "B[1]", value: [g, h] },
      ],
    },
    {
      title: "C[0][0]",
      narration: `Row 0 of A dotted with column 0 of B: ${fmt(a)}×${fmt(e)} + ${fmt(b)}×${fmt(g)} = ${fmt(a00)}.`,
      activeNodes: ["a", "b", "c"],
      calculation: `${fmt(a)}×${fmt(e)} + ${fmt(b)}×${fmt(g)} = ${fmt(a00)}`,
      variables: [{ name: "C[0][0]", value: a00 }],
    },
    {
      title: "C[0][1]",
      narration: `Row 0 of A dotted with column 1 of B: ${fmt(a)}×${fmt(f)} + ${fmt(b)}×${fmt(h)} = ${fmt(a01)}.`,
      activeNodes: ["a", "b", "c"],
      calculation: `${fmt(a)}×${fmt(f)} + ${fmt(b)}×${fmt(h)} = ${fmt(a01)}`,
      variables: [{ name: "C[0][1]", value: a01 }],
    },
    {
      title: "C[1][0]",
      narration: `Row 1 of A dotted with column 0 of B: ${fmt(c)}×${fmt(e)} + ${fmt(d)}×${fmt(g)} = ${fmt(a10)}.`,
      activeNodes: ["a", "b", "c"],
      calculation: `${fmt(c)}×${fmt(e)} + ${fmt(d)}×${fmt(g)} = ${fmt(a10)}`,
      variables: [{ name: "C[1][0]", value: a10 }],
    },
    {
      title: "C[1][1]",
      narration: `Row 1 of A dotted with column 1 of B: ${fmt(c)}×${fmt(f)} + ${fmt(d)}×${fmt(h)} = ${fmt(a11)}.`,
      activeNodes: ["a", "b", "c"],
      calculation: `${fmt(c)}×${fmt(f)} + ${fmt(d)}×${fmt(h)} = ${fmt(a11)}`,
      variables: [{ name: "C[1][1]", value: a11 }],
    },
    {
      title: "Result",
      narration: `C = [[${fmt(a00)}, ${fmt(a01)}], [${fmt(a10)}, ${fmt(a11)}]].`,
      activeNodes: ["c"],
      object: {
        title: "C",
        fields: [
          { name: "C[0]", value: [a00, a01], type: "row" },
          { name: "C[1]", value: [a10, a11], type: "row" },
        ],
      },
    },
  ];
  return finish(frames, `[[${fmt(a00)}, ${fmt(a01)}], [${fmt(a10)}, ${fmt(a11)}]]`);
};

export const softmax: TemplateFn = (inputs) => {
  const temperature = Math.max(0.1, num(inputs, "temperature", 1));
  const logits = [num(inputs, "z1", 2), num(inputs, "z2", 1), num(inputs, "z3", 0.1)];
  const scaled = logits.map((z) => z / temperature);
  const exps = scaled.map((z) => Math.exp(z));
  const sum = exps.reduce((total, value) => total + value, 0);
  const probabilities = exps.map((value) => value / sum);
  const best = probabilities.indexOf(Math.max(...probabilities));

  const frames: SimFrame[] = [
    {
      title: "Logits and temperature",
      narration: `Softmax turns the three raw scores into probabilities that sum to 1. Dividing by T = ${fmt(temperature)} controls how sharp the distribution is.`,
      activeNodes: ["input"],
      formula: "p_i = e^(z_i / T) / Σ e^(z_j / T)",
      variables: [{ name: "z", value: logits }, { name: "T", value: temperature }],
    },
    {
      title: "Scale by temperature",
      narration: `z / T = [${scaled.map(fmt).join(", ")}].`,
      activeNodes: ["model"],
      calculation: `[${logits.map(fmt).join(", ")}] / ${fmt(temperature)} = [${scaled.map(fmt).join(", ")}]`,
      variables: [{ name: "z/T", value: scaled }],
    },
    {
      title: "Exponentiate",
      narration: `e^(z/T) = [${exps.map((value) => fmt(Math.round(value * 1000) / 1000)).join(", ")}].`,
      activeNodes: ["logits"],
      calculation: `exp = [${exps.map((value) => fmt(Math.round(value * 1000) / 1000)).join(", ")}]`,
      variables: [{ name: "exp", value: exps.map((value) => Math.round(value * 1000) / 1000) }],
    },
    {
      title: "Normalise",
      narration: `Divide each exponentiated score by their sum (${fmt(Math.round(sum * 1000) / 1000)}) to get probabilities.`,
      activeNodes: ["softmax", "prediction"],
      calculation: `sum = ${fmt(Math.round(sum * 1000) / 1000)}`,
      variables: [{ name: "p", value: probabilities.map((value) => Math.round(value * 1000) / 1000) }],
    },
  ];
  const rounded = probabilities.map((value) => Math.round(value * 1000) / 1000);
  frames.push({
    title: "Prediction",
    narration: `Class ${best + 1} has the highest probability (${fmt(rounded[best])}).`,
    activeNodes: ["prediction"],
    object: {
      title: "probabilities",
      fields: [
        { name: "class 1", value: rounded[0], type: "float" },
        { name: "class 2", value: rounded[1], type: "float" },
        { name: "class 3", value: rounded[2], type: "float" },
        { name: "argmax", value: best + 1, type: "int" },
      ],
    },
    branch: { condition: "argmax(p)", taken: true },
  });
  return finish(frames, `class ${best + 1} (p = ${fmt(rounded[best])})`);
};

const DATA: Array<[number, number]> = [
  [1, 2],
  [2, 4],
  [3, 6],
];

export const gradientDescent: TemplateFn = (inputs) => {
  const learningRate = Math.max(0.001, Math.min(1, num(inputs, "learningRate", 0.1)));
  const steps = Math.max(1, Math.min(20, Math.round(num(inputs, "steps", 5))));
  let weight = num(inputs, "initialWeight", 0);

  const loss = (w: number): number => {
    let total = 0;
    for (const [x, y] of DATA) {
      const error = w * x - y;
      total += error * error;
    }
    return total / DATA.length;
  };
  const gradient = (w: number): number => {
    let total = 0;
    for (const [x, y] of DATA) total += 2 * (w * x - y) * x;
    return total / DATA.length;
  };

  const frames: SimFrame[] = [
    {
      title: "Fit y = w·x",
      narration: "One weight is adjusted by gradient descent to fit three points: (1,2), (2,4), (3,6). The loss is the mean squared error.",
      activeNodes: ["model"],
      formula: "L(w) = 1/m · Σ (w·x_i − y_i)²",
      variables: [{ name: "w", value: weight }, { name: "loss", value: Math.round(loss(weight) * 1000) / 1000 }],
    },
  ];

  for (let step = 1; step <= steps; step++) {
    const currentLoss = loss(weight);
    const grad = gradient(weight);
    const next = weight - learningRate * grad;
    frames.push({
      title: `Step ${step}`,
      narration: `Loss = ${fmt(Math.round(currentLoss * 1000) / 1000)}. The gradient is ${fmt(Math.round(grad * 1000) / 1000)}, so w moves against it by learning rate ${fmt(learningRate)}.`,
      activeNodes: ["model", "update"],
      formula: "w ← w − η · dL/dw",
      calculation: `${fmt(Math.round(weight * 1000) / 1000)} − ${fmt(learningRate)} × ${fmt(Math.round(grad * 1000) / 1000)} = ${fmt(Math.round(next * 1000) / 1000)}`,
      variables: [
        { name: "step", value: step },
        { name: "w", value: Math.round(next * 1000) / 1000 },
        { name: "loss", value: Math.round(loss(next) * 1000) / 1000 },
      ],
      loop: { iteration: step, of: steps },
    });
    weight = next;
    if (!Number.isFinite(weight)) throw new InputError("The learning rate is too large for this data — the weight diverged.");
  }

  frames.push({
    title: "Trained",
    narration: `After ${steps} step${steps === 1 ? "" : "s"} the weight is ${fmt(Math.round(weight * 1000) / 1000)} with loss ${fmt(Math.round(loss(weight) * 1000) / 1000)}. The true value is 2.`,
    activeNodes: ["update"],
    variables: [{ name: "w", value: Math.round(weight * 1000) / 1000 }, { name: "loss", value: Math.round(loss(weight) * 1000) / 1000 }],
  });
  return finish(frames, `w ≈ ${fmt(Math.round(weight * 1000) / 1000)}`);
};
