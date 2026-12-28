import type { LessonScene } from "../schema.ts";

// Sample scene: an HTTP GET through a cache and a database.

const code = `export async function GET(request) {
  const key = request.url;
  const cached = await cache.get(key);
  if (cached) return json(JSON.parse(cached));

  const rows = await db.query("select id, name from items");
  await cache.set(key, JSON.stringify(rows));
  return json(rows);
}`;

export const httpRequestLesson: LessonScene = {
  version: 1,
  id: "http-request",
  title: "How a request travels",
  module: "Networking",
  summary: "Follow one GET from the browser through the API, the cache and the database — and back.",
  minutes: 4,
  code: { path: "api/items.ts", language: "ts", source: code },
  groups: [],
  nodes: [
    { id: "browser", label: "Browser", component: "client", detail: "Starts the request and waits for the response.", layout: { column: 0, row: 0 } },
    { id: "api", label: "API server", component: "api", detail: "Runs the handler that coordinates the cache and the database.", layout: { column: 2, row: 0 } },
    { id: "cache", label: "Cache", component: "cache", detail: "Fast key/value store. A hit answers without touching the database.", layout: { column: 4, row: -1 } },
    { id: "db", label: "Database", component: "database", detail: "Source of truth for the rows.", layout: { column: 4, row: 1 } },
  ],
  edges: [
    { id: "b-a", from: "browser", to: "api", label: "GET /items", kind: "call" },
    { id: "a-c", from: "api", to: "cache", label: "get key", kind: "data" },
    { id: "c-a", from: "cache", to: "api", label: "miss", kind: "return", branch: "false" },
    { id: "a-d", from: "api", to: "db", label: "SELECT", kind: "data" },
    { id: "d-a", from: "db", to: "api", label: "rows", kind: "return" },
    { id: "a-b", from: "api", to: "browser", label: "200 OK", kind: "return" },
  ],
  steps: [
    {
      id: "send",
      title: "The request leaves the browser",
      body: "The address is resolved and the browser opens a connection to the API server, sending one GET.",
      insight: "Every request is a round trip. The further it travels, the more time is spent in transit.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["browser"] },
        { kind: "flow", at: 0.15, duration: 0.6, edges: ["b-a"], packets: 2, label: "GET /items" },
        { kind: "state", at: 0.1, node: "api", state: "handling" },
        { kind: "source", at: 0.1, path: "api/items.ts", lines: [1, 2] },
      ],
      source: { path: "api/items.ts", lines: [1, 2] },
    },
    {
      id: "cache-check",
      title: "The handler checks the cache first",
      body: "Before any query runs, the handler asks the cache for this URL's key. Its first move is always the cheap one.",
      insight: "A cache hit is a short trip; the database is only worth a visit when nothing can be reused.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "cache"] },
        { kind: "flow", at: 0.15, duration: 0.5, edges: ["a-c"], packets: 2, label: "get key" },
        { kind: "variable", at: 0.2, name: "key", value: "GET /items" },
        { kind: "variable", at: 0.6, name: "cached", value: null },
        { kind: "state", at: 0.3, node: "cache", state: "miss" },
        { kind: "branch", at: 0.7, condition: "cached !== null", taken: false },
        { kind: "source", at: 0.3, path: "api/items.ts", lines: [3, 5] },
      ],
      source: { path: "api/items.ts", lines: [3, 5] },
    },
    {
      id: "query",
      title: "The cache misses, so the database is asked",
      body: "There is no stored answer for this key, so the handler reads the rows from the database.",
      insight: "The miss is not a failure — it is the one case that has to reach the source of truth.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "db"] },
        { kind: "flow", at: 0.15, duration: 0.5, edges: ["a-d"], packets: 2, label: "SELECT" },
        { kind: "variable", at: 0.3, name: "query", value: "select id, name from items" },
        { kind: "object", at: 0.6, title: "row", fields: [{ name: "id", value: 1, type: "number" }, { name: "name", value: "widget", type: "string" }] },
        { kind: "source", at: 0.3, path: "api/items.ts", lines: [7, 7] },
      ],
      source: { path: "api/items.ts", lines: [7, 7] },
    },
    {
      id: "store",
      title: "The rows go back — and into the cache",
      body: "The database returns the rows. The handler serialises them into the cache before answering, so the next request can stop at the cache.",
      insight: "Write-through keeps the cache warm for the follow-up request.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["db", "api", "cache"] },
        { kind: "flow", at: 0.1, duration: 0.45, edges: ["d-a"], packets: 2, label: "rows" },
        { kind: "transform", at: 0.5, description: "rows → JSON", input: [{ id: 1, name: "widget" }], output: '[{"id":1,"name":"widget"}]' },
        { kind: "flow", at: 0.55, duration: 0.4, edges: ["a-c"], packets: 1, label: "SET key" },
        { kind: "state", at: 0.6, node: "cache", state: "warm" },
        { kind: "source", at: 0.55, path: "api/items.ts", lines: [8, 8] },
      ],
      source: { path: "api/items.ts", lines: [8, 8] },
    },
    {
      id: "respond",
      title: "The response returns to the browser",
      body: "The handler sends the rows back the way the request came. The browser receives a 200 and renders them.",
      insight: "The whole visit is one request/response pair, with an extra stop at the cache on the way out.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "browser"] },
        { kind: "flow", at: 0.2, duration: 0.6, edges: ["a-b"], packets: 2, label: "200 OK" },
        { kind: "state", at: 0.7, node: "browser", state: "rendering" },
        { kind: "text", at: 0.8, text: "One request, one response — the cache got written on the way out." },
      ],
      assessment: {
        question: "What happens on the next identical request?",
        options: ["The API queries the database again", "The cache answers and the database is skipped", "The browser serves a cached page"],
        correct: 1,
        explanation: "The handler wrote the rows into the cache before responding, so the next request hits the cache.",
      },
    },
  ],
};
