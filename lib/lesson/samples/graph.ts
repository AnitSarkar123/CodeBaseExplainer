import type { LessonScene } from "../schema.ts";

// Sample scene: breadth-first search over a graph, using tree/graph/array
// components with structured data.

const code = `def bfs(graph, start):
    visited = []
    frontier = [start]
    while frontier:
        node = frontier.pop(0)
        visited.append(node)
        for next in graph[node]:
            if next not in visited:
                frontier.append(next)
    return visited`;

export const graphLesson: LessonScene = {
  version: 1,
  id: "graph-bfs",
  title: "Breadth-first search",
  module: "Algorithms",
  summary: "Watch BFS explore a graph level by level, with its frontier and visited set updating step by step.",
  minutes: 5,
  code: { path: "bfs.py", language: "python", source: code },
  groups: [],
  nodes: [
    { id: "graph", label: "graph", component: "graph", detail: "The adjacency list the search walks.", layout: { column: 1, row: 0 }, data: { graph: { vertices: ["A", "B", "C", "D", "E"], edges: [["A", "B"], ["A", "C"], ["B", "D"], ["C", "D"], ["D", "E"]] } } },
    { id: "explore", label: "bfs(graph, start)", component: "function", detail: "Pops one node and looks at its neighbours.", layout: { column: 3, row: 0 } },
    { id: "frontier", label: "frontier", component: "array", detail: "Nodes found but not visited yet.", layout: { column: 5, row: 0 }, data: { items: ["A"] } },
    { id: "visited", label: "visited", component: "array", detail: "Nodes already visited, in visit order.", layout: { column: 7, row: 0 }, data: { items: [] } },
    { id: "done", label: "result", component: "class", detail: "The visit order returned by the search.", layout: { column: 9, row: 0 } },
  ],
  edges: [
    { id: "e-g", from: "explore", to: "graph", label: "neighbours", kind: "data" },
    { id: "f-e", from: "frontier", to: "explore", label: "dequeue", kind: "data" },
    { id: "e-f", from: "explore", to: "frontier", label: "enqueue", kind: "data" },
    { id: "e-v", from: "explore", to: "visited", label: "mark", kind: "data" },
    { id: "e-d", from: "explore", to: "done", label: "return", kind: "return", branch: "true" },
  ],
  steps: [
    {
      id: "start",
      title: "Start at A",
      body: "The search begins at A. A is put in the frontier — the list of nodes to visit next — and nothing is visited yet.",
      insight: "The frontier holds the boundary between explored and unexplored parts of the graph.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["explore", "frontier"] },
        { kind: "variable", at: 0.1, name: "start", value: "A" },
        { kind: "variable", at: 0.3, name: "frontier", value: ["A"] },
        { kind: "state", at: 0.2, node: "frontier", state: "1 open" },
        { kind: "source", at: 0.15, path: "bfs.py", lines: [2, 3] },
      ],
      source: { path: "bfs.py", lines: [2, 3] },
    },
    {
      id: "pop",
      title: "Dequeue A",
      body: "The loop takes the front of the frontier — A — and marks it visited. Now its neighbours are worth looking at.",
      insight: "BFS removes from the front and adds to the back, which keeps it level by level.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["frontier", "explore"] },
        { kind: "flow", at: 0.1, duration: 0.45, edges: ["f-e"], packets: 1, label: "dequeue A" },
        { kind: "loop", at: 0.3, iteration: 1, label: "visit A" },
        { kind: "transform", at: 0.5, description: "visited: [] → [A]", input: [], output: ["A"] },
        { kind: "state", at: 0.5, node: "visited", state: "1 visited" },
        { kind: "source", at: 0.2, path: "bfs.py", lines: [5, 6] },
      ],
      source: { path: "bfs.py", lines: [5, 6] },
    },
    {
      id: "neighbours",
      title: "Look at A's neighbours",
      body: "A has two neighbours in the graph: B and C. Both are unvisited, so both go into the frontier.",
      insight: "The edge list is the only source of neighbours — nothing else is guessed.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["explore", "graph", "frontier"] },
        { kind: "flow", at: 0.1, duration: 0.4, edges: ["e-g"], packets: 2, label: "neighbours of A" },
        { kind: "flow", at: 0.5, duration: 0.4, edges: ["e-f"], packets: 2, label: "enqueue B, C" },
        { kind: "variable", at: 0.6, name: "frontier", value: ["B", "C"] },
        { kind: "state", at: 0.6, node: "frontier", state: "2 open" },
        { kind: "source", at: 0.5, path: "bfs.py", lines: [7, 9] },
      ],
      source: { path: "bfs.py", lines: [7, 9] },
    },
    {
      id: "visit-b",
      title: "Visit B, add D",
      body: "B is next in the frontier. Its only unvisited neighbour is D, so D is appended after C.",
      insight: "C was already waiting, so B's child joins the back of the queue — the level order is preserved.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["explore", "frontier"] },
        { kind: "loop", at: 0.1, iteration: 2, of: 5, label: "visit B" },
        { kind: "flow", at: 0.2, duration: 0.35, edges: ["f-e"], packets: 1, label: "dequeue B" },
        { kind: "flow", at: 0.5, duration: 0.35, edges: ["e-f"], packets: 1, label: "enqueue D" },
        { kind: "variable", at: 0.6, name: "frontier", value: ["C", "D"] },
        { kind: "variable", at: 0.6, name: "visited", value: ["A", "B"] },
      ],
      source: { path: "bfs.py", lines: [5, 9] },
    },
    {
      id: "visit-c",
      title: "Visit C — D is already queued",
      body: "C also points at D, but D is already in the frontier. The check next not in visited stops a duplicate.",
      insight: "Marking nodes when they enter the frontier prevents revisiting them from another path.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["explore", "graph", "frontier"] },
        { kind: "loop", at: 0.1, iteration: 3, of: 5, label: "visit C" },
        { kind: "flow", at: 0.2, duration: 0.35, edges: ["e-g"], packets: 1, label: "D already seen" },
        { kind: "variable", at: 0.5, name: "frontier", value: ["D"] },
        { kind: "variable", at: 0.5, name: "visited", value: ["A", "B", "C"] },
        { kind: "state", at: 0.5, node: "frontier", state: "1 open" },
      ],
      source: { path: "bfs.py", lines: [8, 8] },
    },
    {
      id: "finish",
      title: "Visit D and reach E",
      body: "D's neighbour E is unvisited, so E is enqueued and visited. The frontier empties and the search returns the visit order.",
      insight: "The search stops when the frontier is empty — every reachable node has been visited once.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["explore", "visited", "done"] },
        { kind: "loop", at: 0.1, iteration: 4, of: 5, label: "visit D, E" },
        { kind: "branch", at: 0.4, condition: "frontier is empty", taken: true },
        { kind: "flow", at: 0.5, duration: 0.4, edges: ["e-d"], packets: 1, label: "visited order" },
        { kind: "variable", at: 0.5, name: "visited", value: ["A", "B", "C", "D", "E"] },
        { kind: "object", at: 0.6, title: "result", fields: [{ name: "order", value: ["A", "B", "C", "D", "E"], type: "string[]" }, { name: "levels", value: 3, type: "int" }] },
      ],
      assessment: {
        question: "Why does BFS visit B and C before D?",
        options: ["Because D is farther in the alphabet", "Because B and C were enqueued at the previous level", "Because the graph has a cycle"],
        correct: 1,
        explanation: "BFS processes the frontier in FIFO order, so every node at one level is visited before the next level.",
      },
    },
  ],
};
