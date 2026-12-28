import type { LessonScene } from "../schema.ts";

// Sample scene: a producer, a queue, a worker with retries and a dead-letter queue.

const code = `async function consume(job) {
  try {
    await db.insert(job.payload);
    await queue.ack(job.id);
  } catch (error) {
    if (job.attempts < 3) await queue.retry(job);
    else await deadLetter.add(job);
  }
}`;

export const queueLesson: LessonScene = {
  version: 1,
  id: "queue",
  title: "A background job queue",
  module: "Backend",
  summary: "A producer publishes jobs, a worker claims them, retries a failure and finally dead-letters it.",
  minutes: 5,
  code: { path: "worker.js", language: "js", source: code },
  groups: [],
  nodes: [
    { id: "producer", label: "Producer", component: "worker", detail: "Publishes jobs to the queue and returns immediately.", layout: { column: 0, row: 0 } },
    { id: "queue", label: "Jobs queue", component: "queue", detail: "Durable queue of pending jobs.", layout: { column: 2, row: 0 } },
    { id: "consumer", label: "Worker", component: "worker", detail: "Claims one job at a time and runs it.", layout: { column: 4, row: 0 } },
    { id: "db", label: "Database", component: "database", detail: "Where the job's payload is written.", layout: { column: 6, row: -1 } },
    { id: "dlq", label: "Dead letter", component: "queue", detail: "Jobs that kept failing go here for inspection.", layout: { column: 6, row: 1 } },
  ],
  edges: [
    { id: "p-q", from: "producer", to: "queue", label: "publish", kind: "data" },
    { id: "q-w", from: "queue", to: "consumer", label: "claim", kind: "data" },
    { id: "w-db", from: "consumer", to: "db", label: "insert", kind: "data" },
    { id: "w-q", from: "consumer", to: "queue", label: "ack", kind: "return" },
    { id: "w-dlq", from: "consumer", to: "dlq", label: "dead-letter", kind: "data", branch: "true" },
    { id: "w-retry", from: "consumer", to: "queue", label: "retry", kind: "return", branch: "false" },
  ],
  steps: [
    {
      id: "publish",
      title: "A producer publishes jobs",
      body: "The request handler enqueues three jobs and immediately answers the user. The work will happen later, somewhere else.",
      insight: "Enqueueing is fast; the queue is what lets the request return before the work is done.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["producer"] },
        { kind: "flow", at: 0.1, duration: 0.5, edges: ["p-q"], packets: 3, label: "jobs" },
        { kind: "state", at: 0.1, node: "queue", state: "3 waiting" },
        { kind: "variable", at: 0.4, name: "queued", value: 3 },
        { kind: "source", at: 0.2, path: "worker.js", lines: [1, 1] },
      ],
      source: { path: "worker.js", lines: [1, 1] },
    },
    {
      id: "claim",
      title: "A worker claims a job",
      body: "The worker takes the first job off the queue and holds it while it processes. A claim is a lease: the job will not be handed to a second worker.",
      insight: "Claiming before work starts is what lets a crashed worker's job be retried.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["queue", "consumer"] },
        { kind: "flow", at: 0.15, duration: 0.45, edges: ["q-w"], packets: 1, label: "claim" },
        { kind: "state", at: 0.1, node: "queue", state: "2 waiting" },
        { kind: "state", at: 0.4, node: "consumer", state: "processing" },
        { kind: "loop", at: 0.6, iteration: 1, of: 3, label: "attempt" },
        { kind: "variable", at: 0.5, name: "attempts", value: 1 },
      ],
      source: { path: "worker.js", lines: [2, 2] },
    },
    {
      id: "process",
      title: "The worker processes the job",
      body: "The worker writes the job payload into the database. This is the real work the producer deferred.",
      insight: "The queue turned a slow write into a short request and a later task.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["consumer", "db"] },
        { kind: "flow", at: 0.1, duration: 0.4, edges: ["w-db"], packets: 2, label: "insert" },
        { kind: "object", at: 0.4, title: "job", fields: [{ name: "id", value: 42, type: "int" }, { name: "payload", value: { user: "ada" }, type: "object" }] },
        { kind: "transform", at: 0.55, description: "payload → row", input: { user: "ada" }, output: { id: 42, user: "ada" } },
        { kind: "source", at: 0.3, path: "worker.js", lines: [3, 3] },
      ],
      source: { path: "worker.js", lines: [3, 3] },
    },
    {
      id: "fail",
      title: "One job fails mid-write",
      body: "The database write for the next job throws. The worker catches the error and checks how many times this job has been tried.",
      insight: "A failure must be classified: retry when there is budget, move aside when there is not.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["consumer"] },
        { kind: "branch", at: 0.2, condition: "attempts < 3", taken: false },
        { kind: "variable", at: 0.3, name: "attempts", value: 3 },
        { kind: "text", at: 0.5, text: "attempts = 3: the retry budget is used up" },
        { kind: "source", at: 0.3, path: "worker.js", lines: [6, 7] },
      ],
      source: { path: "worker.js", lines: [6, 7] },
    },
    {
      id: "dead-letter",
      title: "The job goes to the dead-letter queue",
      body: "With no attempts left, the worker moves the job to the dead-letter queue instead of retrying forever.",
      insight: "Dead-lettering keeps a broken job from blocking the queue, while keeping it for a human to look at.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["consumer", "dlq"] },
        { kind: "flow", at: 0.15, duration: 0.5, edges: ["w-dlq"], packets: 1, label: "dead-letter" },
        { kind: "state", at: 0.4, node: "dlq", state: "1 failed" },
        { kind: "state", at: 0.5, node: "consumer", state: "idle" },
        { kind: "object", at: 0.7, title: "dead letter", fields: [{ name: "job", value: 42, type: "int" }, { name: "error", value: "constraint failed", type: "string" }] },
      ],
      source: { path: "worker.js", lines: [7, 7] },
    },
    {
      id: "ack",
      title: "The successful job is acknowledged",
      body: "The worker acknowledges a job that succeeded. The queue deletes it and the worker moves on to the next one.",
      insight: "Ack is the end of the lease; without it a job would be delivered again.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["consumer", "queue"] },
        { kind: "flow", at: 0.15, duration: 0.45, edges: ["w-q"], packets: 1, label: "ack" },
        { kind: "state", at: 0.5, node: "queue", state: "1 waiting" },
        { kind: "highlight", at: 0.5, nodes: ["db"] },
      ],
      assessment: {
        question: "Why not retry the failed job forever?",
        options: ["Retries are expensive but always safe", "A job that keeps failing would block the queue and hide the bug", "The queue can only hold three jobs"],
        correct: 1,
        explanation: "The retry budget deposits a permanently broken job in the dead-letter queue instead of looping on it.",
      },
    },
  ],
};
