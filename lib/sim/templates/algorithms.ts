import type { JsonValue } from "../../lesson/schema.ts";
import type { SimFrame } from "../schema.ts";
import { InputError, finish, fmt, listText, num, numberList, textOf, type TemplateFn } from "./helpers.ts";

// Deterministic algorithm templates. Each one is a small pure simulator that
// turns learner inputs into an ordered trace of frames — the browser runs it,
// nothing is sent to a server and no code is evaluated.

const DEFAULT_ARRAY = [3, 7, 11, 15, 19, 23, 29];

function stackOf(frames: Array<{ name: string; args?: JsonValue[] }>) {
  return frames.map((frame) => ({ ...frame }));
}

export const arraySearch: TemplateFn = (inputs, params) => {
  const array = numberList(params.array, DEFAULT_ARRAY);
  const target = num(inputs, "target", 19);
  const variant = textOf(inputs, "variant", "linear");
  if (array.length === 0) throw new InputError("The array is empty — give it at least one number.");
  if (array.length > 16) throw new InputError("Keep the array to 16 numbers or fewer.");

  const frames: SimFrame[] = [];
  const variables = [{ name: "target", value: target }];

  if (variant === "binary") {
    for (let i = 1; i < array.length; i++) {
      if (array[i] < array[i - 1]) throw new InputError("Binary search needs a sorted array.");
    }
    let low = 0;
    let high = array.length - 1;
    let found = -1;
    frames.push({
      title: "Binary search",
      narration: `Find ${target} in the sorted array ${listText(array)}. Start with low = 0 and high = ${high}.`,
      activeNodes: ["array"],
      variables: [...variables, { name: "low", value: low }, { name: "high", value: high }],
    });
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      frames.push({
        title: `Check the middle`,
        narration: `mid = floor((${low} + ${high}) / 2) = ${mid}. Compare array[${mid}] = ${array[mid]} with ${target}.`,
        activeNodes: ["array"],
        nodeStates: { array: `mid = ${mid}` },
        variables: [...variables, { name: "low", value: low }, { name: "high", value: high }, { name: "mid", value: mid }, { name: "array[mid]", value: array[mid] }],
        formula: "mid = ⌊(low + high) / 2⌋",
        calculation: `${array[mid]} ${array[mid] === target ? "=" : array[mid] < target ? "<" : ">"} ${target}`,
        branch: { condition: `array[mid] === ${target}`, taken: array[mid] === target },
      });
      if (array[mid] === target) {
        found = mid;
        break;
      }
      if (array[mid] < target) low = mid + 1;
      else high = mid - 1;
    }
    frames.push({
      title: found >= 0 ? "Found" : "Not found",
      narration: found >= 0 ? `${target} is at index ${found}.` : `${target} is not in the array — the search range became empty.`,
      activeNodes: ["array"],
      variables,
      output: found >= 0 ? `${target} found at index ${found}` : `${target} is not in the array`,
    });
    return finish(frames, found >= 0 ? `${target} found at index ${found}` : `${target} is not in the array`);
  }

  let found = -1;
  frames.push({
    title: "Linear search",
    narration: `Walk ${listText(array)} left to right looking for ${target}.`,
    activeNodes: ["array"],
    variables,
  });
  for (let i = 0; i < array.length; i++) {
    const hit = array[i] === target;
    frames.push({
      title: `Compare index ${i}`,
      narration: `array[${i}] = ${array[i]}. ${hit ? "That matches the target." : "Not the target — move on."}`,
      activeNodes: ["array"],
      nodeStates: { array: `i = ${i}` },
      variables: [...variables, { name: "i", value: i }, { name: "array[i]", value: array[i] }],
      calculation: `array[${i}] = ${array[i]} ${hit ? "=" : "≠"} ${target}`,
      loop: { iteration: i + 1, of: array.length },
      branch: { condition: `array[i] === ${target}`, taken: hit },
    });
    if (hit) {
      found = i;
      break;
    }
  }
  frames.push({
    title: found >= 0 ? "Found" : "Not found",
    narration: found >= 0 ? `${target} is at index ${found}.` : `${target} does not appear in the array.`,
    activeNodes: ["array"],
    variables,
    output: found >= 0 ? `${target} found at index ${found}` : `${target} is not in the array`,
  });
  return finish(frames, found >= 0 ? `${target} found at index ${found}` : `${target} is not in the array`);
};

export const sort: TemplateFn = (inputs) => {
  const raw = textOf(inputs, "array", "5, 2, 9, 1, 6");
  const values = raw
    .split(/[\s,]+/)
    .filter((part) => part !== "")
    .map((part) => Number(part));
  if (values.length === 0 || values.some((value) => !Number.isFinite(value))) {
    throw new InputError("Enter numbers separated by commas, e.g. 5, 2, 9, 1.");
  }
  if (values.length > 12) throw new InputError("Keep the array to 12 numbers or fewer.");

  const array = [...values];
  const frames: SimFrame[] = [
    { title: "Bubble sort", narration: `Sort ${listText(array)} by repeatedly comparing neighbours and swapping when out of order.`, activeNodes: ["array"], variables: [{ name: "array", value: array }] },
  ];
  const n = array.length;
  for (let pass = 0; pass < n - 1; pass++) {
    let swapped = false;
    for (let j = 0; j < n - 1 - pass; j++) {
      const comparison = `${array[j]} ${array[j] <= array[j + 1] ? "≤" : ">"} ${array[j + 1]}`;
      if (array[j] > array[j + 1]) {
        const [left, right] = [array[j], array[j + 1]];
        array[j] = right;
        array[j + 1] = left;
        swapped = true;
        frames.push({
          title: `Swap positions ${j} and ${j + 1}`,
          narration: `${comparison}, so swap them.`,
          activeNodes: ["array"],
          nodeStates: { array: `pass ${pass + 1}` },
          variables: [{ name: "array", value: [...array] }, { name: "j", value: j }],
          calculation: `${left} ↔ ${right}`,
          formula: `array = ${listText(array)}`,
          loop: { iteration: pass * n + j + 1, of: (n - 1) * (n - 1) },
        });
      } else {
        frames.push({
          title: `Compare positions ${j} and ${j + 1}`,
          narration: `${comparison}, so no swap is needed.`,
          activeNodes: ["array"],
          variables: [{ name: "array", value: [...array] }, { name: "j", value: j }],
          calculation: comparison,
        });
      }
    }
    frames.push({
      title: `Pass ${pass + 1} complete`,
      narration: `The largest value in the unsorted part has bubbled to the end: ${listText(array)}.`,
      activeNodes: ["array"],
      variables: [{ name: "array", value: [...array] }],
    });
    if (!swapped) break;
  }
  frames.push({ title: "Sorted", narration: `The array is sorted: ${listText(array)}.`, activeNodes: ["array"], variables: [{ name: "array", value: [...array] }] });
  return finish(frames, listText(array));
};

export const recursion: TemplateFn = (inputs) => {
  const n = Math.max(1, Math.min(8, Math.round(num(inputs, "n", 5))));
  const frames: SimFrame[] = [];
  const stack: Array<{ name: string; args?: JsonValue[] }> = [];
  stack.push({ name: "fact", args: [n] });
  frames.push({
    title: `Call fact(${n})`,
    narration: `fact(${n}) needs the value of fact(${n - 1}) before it can multiply.`,
    activeNodes: ["call"],
    stack: stackOf(stack),
    variables: [{ name: "n", value: n }],
    calculation: `fact(${n}) = ${n} × fact(${n - 1})`,
  });
  for (let k = n; k > 1; k--) {
    stack.push({ name: "fact", args: [k - 1] });
    frames.push({
      title: `fact(${k}) calls fact(${k - 1})`,
      narration: `The frame for fact(${k}) pauses while fact(${k - 1}) runs on top of it.`,
      activeNodes: ["call"],
      stack: stackOf(stack),
      variables: [{ name: "n", value: k - 1 }],
      loop: { iteration: n - (k - 1), of: n },
      calculation: `fact(${k - 1}) is needed by fact(${k})`,
    });
  }
  let value = 1;
  stack.pop();
  frames.push({
    title: "Base case",
    narration: `n = 1 is the base case, so fact(1) returns 1 without recursing.`,
    activeNodes: ["call", "base"],
    stack: stackOf(stack),
    branch: { condition: "n <= 1", taken: true },
    variables: [{ name: "return", value: 1 }],
    output: null,
  });
  for (let k = 2; k <= n; k++) {
    value *= k;
    stack.pop();
    frames.push({
      title: `fact(${k}) returns ${value}`,
      narration: `fact(${k}) multiplies its own n (${k}) by the returned ${value / k}, then returns ${value}.`,
      activeNodes: ["call", "mul"],
      stack: stackOf(stack),
      variables: [{ name: "return", value }],
      calculation: `fact(${k}) = ${k} × ${value / k} = ${value}`,
      formula: "fact(n) = n × fact(n − 1)",
    });
  }
  frames.push({ title: "Done", narration: `All frames have returned. fact(${n}) = ${value}.`, activeNodes: ["result"], variables: [{ name: "result", value }] });
  return finish(frames, `${n}! = ${value}`);
};

export const swapVars: TemplateFn = (inputs) => {
  const a = num(inputs, "a", 3);
  const b = num(inputs, "b", 8);
  const stack = [{ name: "swap", args: [a, b] as JsonValue[] }];
  const frames: SimFrame[] = [
    { title: "Two variables", narration: `a = ${fmt(a)}, b = ${fmt(b)}. The caller wants swap(a, b) to exchange them.`, activeNodes: ["caller"], variables: [{ name: "a", value: a }, { name: "b", value: b }] },
    { title: "Call swap(a, b)", narration: "The values are passed as arguments. Inside the function, a and b are the parameters x and y.", activeNodes: ["caller", "swap"], stack: stackOf(stack), variables: [{ name: "x", value: a }, { name: "y", value: b }] },
    { title: "temp = x", narration: `Store x (${fmt(a)}) in a temporary variable so it is not lost.`, activeNodes: ["swap"], stack: stackOf(stack), variables: [{ name: "temp", value: a }, { name: "x", value: a }, { name: "y", value: b }], calculation: `temp = ${fmt(a)}` },
    { title: "x = y", narration: "Overwrite x with y.", activeNodes: ["swap"], stack: stackOf(stack), variables: [{ name: "temp", value: a }, { name: "x", value: b }, { name: "y", value: b }], calculation: `x = ${fmt(b)}` },
    { title: "y = temp", narration: "Overwrite y with the stored original x.", activeNodes: ["swap"], stack: stackOf(stack), variables: [{ name: "temp", value: a }, { name: "x", value: b }, { name: "y", value: a }], calculation: `y = ${fmt(a)}` },
    { title: "Return", narration: "The function returns; the caller receives the swapped values.", activeNodes: ["caller"], variables: [{ name: "a", value: b }, { name: "b", value: a }] },
  ];
  return finish(frames, `a = ${fmt(b)}, b = ${fmt(a)}`);
};

type ExprNode = { kind: "num"; value: number } | { kind: "bin"; op: string; left: ExprNode; right: ExprNode };

function tokenize(source: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < source.length && /[0-9.]/.test(source[j])) j += 1;
      tokens.push(source.slice(i, j));
      i = j;
    } else if ("+-*/()".includes(ch)) {
      tokens.push(ch);
      i += 1;
    } else {
      throw new InputError(`Unexpected character "${ch}" — use numbers, + - * / and parentheses.`);
    }
  }
  return tokens;
}

function parseExpression(tokens: string[]): ExprNode {
  let pos = 0;
  const peek = () => tokens[pos];
  const parseAdd = (): ExprNode => {
    let left = parseMul();
    while (peek() === "+" || peek() === "-") {
      const op = tokens[pos++];
      left = { kind: "bin", op, left, right: parseMul() };
    }
    return left;
  };
  const parseMul = (): ExprNode => {
    let left = parseAtom();
    while (peek() === "*" || peek() === "/") {
      const op = tokens[pos++];
      left = { kind: "bin", op, left, right: parseAtom() };
    }
    return left;
  };
  const parseAtom = (): ExprNode => {
    const token = tokens[pos];
    if (token === "(") {
      pos += 1;
      const inner = parseAdd();
      if (tokens[pos] !== ")") throw new InputError("Missing a closing parenthesis.");
      pos += 1;
      return inner;
    }
    if (token === undefined) throw new InputError("The expression ends unexpectedly.");
    const value = Number(token);
    if (!Number.isFinite(value)) throw new InputError(`"${token}" is not a number.`);
    pos += 1;
    return { kind: "num", value };
  };
  const ast = parseAdd();
  if (pos !== tokens.length) throw new InputError(`Unexpected "${tokens[pos]}" after the expression.`);
  return ast;
}

export const expression: TemplateFn = (inputs) => {
  const source = textOf(inputs, "expression", "2 + 3 * (4 - 1)");
  if (source.trim() === "") throw new InputError("Enter an arithmetic expression, e.g. 2 + 3 * (4 - 1).");
  if (source.length > 80) throw new InputError("Keep the expression under 80 characters.");
  const ast = parseExpression(tokenize(source));
  const frames: SimFrame[] = [{ title: "Parse the expression", narration: `First the expression "${source}" is parsed so operator precedence and parentheses decide the order of evaluation.`, formula: source }];
  const evaluate = (node: ExprNode): number => {
    if (node.kind === "num") return node.value;
    const left = evaluate(node.left);
    const right = evaluate(node.right);
    if (node.op === "/" && right === 0) throw new InputError("Division by zero — change the expression.");
    const value = node.op === "+" ? left + right : node.op === "-" ? left - right : node.op === "*" ? left * right : left / right;
    frames.push({
      title: `Evaluate ${node.op}`,
      narration: `${fmt(left)} ${node.op} ${fmt(right)} = ${fmt(value)}.`,
      calculation: `${fmt(left)} ${node.op} ${fmt(right)} = ${fmt(value)}`,
      variables: [{ name: "value", value }],
    });
    return value;
  };
  const result = evaluate(ast);
  frames.push({ title: "Result", narration: `${source} = ${fmt(result)}.`, formula: `${source} = ${fmt(result)}` });
  return finish(frames, fmt(result));
};

type GraphParam = { vertices: string[]; edges: Array<[string, string]> };

function readGraph(params: Record<string, JsonValue>): GraphParam {
  const raw = params.graph;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, JsonValue>;
    const vertices = Array.isArray(record.vertices) ? record.vertices.filter((item): item is string => typeof item === "string") : [];
    const edges: Array<[string, string]> = [];
    if (Array.isArray(record.edges)) {
      for (const edge of record.edges) {
        if (Array.isArray(edge) && typeof edge[0] === "string" && typeof edge[1] === "string") edges.push([edge[0], edge[1]]);
      }
    }
    if (vertices.length > 0 && vertices.length <= 12) return { vertices, edges };
  }
  return { vertices: ["A", "B", "C", "D", "E"], edges: [["A", "B"], ["A", "C"], ["B", "D"], ["C", "D"], ["D", "E"]] };
}

export const graphBfs: TemplateFn = (inputs, params) => {
  const graph = readGraph(params);
  const start = textOf(inputs, "start", graph.vertices[0]);
  if (!graph.vertices.includes(start)) throw new InputError(`"${start}" is not a vertex of the graph.`);
  const adjacency = new Map<string, string[]>(graph.vertices.map((vertex) => [vertex, []]));
  for (const [from, to] of graph.edges) {
    adjacency.get(from)?.push(to);
    adjacency.get(to)?.push(from);
  }
  const frames: SimFrame[] = [];
  const queue = [start];
  const visited: string[] = [];
  frames.push({ title: "Start", narration: `Breadth-first search starts at ${start}: put it in the queue.`, activeNodes: ["graph", "queue"], variables: [{ name: "queue", value: [...queue] }, { name: "visited", value: [] }] });
  while (queue.length > 0) {
    const node = queue.shift() as string;
    visited.push(node);
    frames.push({
      title: `Visit ${node}`,
      narration: `Take ${node} from the front of the queue and mark it visited.`,
      activeNodes: ["graph", "queue"],
      nodeStates: { graph: `at ${node}` },
      variables: [{ name: "current", value: node }, { name: "queue", value: [...queue] }, { name: "visited", value: [...visited] }],
      loop: { iteration: visited.length, of: graph.vertices.length },
    });
    for (const neighbour of adjacency.get(node) ?? []) {
      if (visited.includes(neighbour) || queue.includes(neighbour)) continue;
      queue.push(neighbour);
      frames.push({
        title: `Enqueue ${neighbour}`,
        narration: `${node} connects to ${neighbour}, which has not been seen yet. Add it to the back of the queue.`,
        activeNodes: ["graph", "queue"],
        variables: [{ name: "queue", value: [...queue] }, { name: "visited", value: [...visited] }],
        branch: { condition: `${neighbour} not visited`, taken: true },
      });
    }
  }
  frames.push({ title: "Done", narration: `The queue is empty. Visit order: ${visited.join(" → ")}.`, activeNodes: ["visited", "result"], variables: [{ name: "visited", value: [...visited] }] });
  return finish(frames, visited.join(" → "));
};

type TreeParam = { value: string; children?: TreeParam[] };

function readTree(params: Record<string, JsonValue>): TreeParam {
  const raw = params.tree;
  const parse = (node: JsonValue): TreeParam | null => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return null;
    const record = node as Record<string, JsonValue>;
    if (typeof record.value !== "string") return null;
    const children = Array.isArray(record.children)
      ? record.children.map(parse).filter((child): child is TreeParam => child !== null)
      : [];
    return { value: record.value, children };
  };
  const tree = parse(raw ?? null);
  return tree ?? {
    value: "D",
    children: [
      { value: "B", children: [{ value: "A" }, { value: "C" }] },
      { value: "F", children: [{ value: "E" }, { value: "G" }] },
    ],
  };
}

export const treeTraversal: TemplateFn = (inputs, params) => {
  const tree = readTree(params);
  const order = textOf(inputs, "order", "in-order");
  if (order !== "in-order" && order !== "pre-order" && order !== "post-order") {
    throw new InputError(`Unknown traversal "${order}".`);
  }
  const frames: SimFrame[] = [];
  const output: string[] = [];
  const stack: Array<{ name: string; args?: JsonValue[] }> = [];
  const walk = (node: TreeParam): void => {
    stack.push({ name: node.value });
    frames.push({
      title: `Enter ${node.value}`,
      narration: order === "pre-order"
        ? `Pre-order records ${node.value} before visiting its children.`
        : `Step into ${node.value}.`,
      activeNodes: ["tree"],
      nodeStates: { tree: node.value },
      stack: stackOf(stack),
    });
    const children = node.children ?? [];
    if (order === "pre-order") {
      output.push(node.value);
      for (const child of children) walk(child);
    } else if (order === "in-order") {
      if (children[0]) walk(children[0]);
      output.push(node.value);
      if (children[1]) walk(children[1]);
    } else {
      for (const child of children) walk(child);
      output.push(node.value);
    }
    stack.pop();
  };
  walk(tree);
  frames.push({
    title: "Traversal complete",
    narration: `${order}: ${output.join(" ")}`,
    activeNodes: ["tree", "result"],
    variables: [{ name: "output", value: [...output] }],
  });
  return finish(frames, output.join(" "));
};
