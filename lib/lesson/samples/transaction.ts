import type { LessonScene } from "../schema.ts";

// Sample scene: a database transaction that fails a check and rolls back.

const code = `BEGIN;
UPDATE accounts SET balance = balance - 50 WHERE id = 1;
UPDATE accounts SET balance = balance + 50 WHERE id = 2;
-- check: balance >= 0
COMMIT;`;

export const transactionLesson: LessonScene = {
  version: 1,
  id: "transaction",
  title: "A database transaction",
  module: "Databases",
  summary: "A transfer that fails its check, rolls back, retries with a valid value and commits.",
  minutes: 5,
  code: { path: "transfer.sql", language: "sql", source: code },
  groups: [],
  nodes: [
    { id: "client", label: "Client", component: "client", detail: "Sends the transfer request.", layout: { column: 0, row: 0 } },
    { id: "api", label: "Transfer service", component: "api", detail: "Opens the transaction and runs the statements.", layout: { column: 2, row: 0 } },
    { id: "db", label: "Postgres", component: "database", detail: "Holds the accounts and the transaction state.", layout: { column: 4, row: 0 } },
    { id: "log", label: "WAL", component: "file", detail: "Write-ahead log: every change is appended before commit.", layout: { column: 4, row: 2 } },
  ],
  edges: [
    { id: "c-a", from: "client", to: "api", label: "POST /transfer", kind: "call" },
    { id: "a-d", from: "api", to: "db", label: "statements", kind: "data" },
    { id: "d-a", from: "db", to: "api", label: "rows / error", kind: "return" },
    { id: "d-l", from: "db", to: "log", label: "append", kind: "data" },
    { id: "a-c", from: "api", to: "client", label: "response", kind: "return" },
  ],
  steps: [
    {
      id: "begin",
      title: "A transfer request arrives",
      body: "The client asks the transfer service to move 50 from account 1 to account 2. The service opens a transaction before touching any row.",
      insight: "BEGIN marks the boundary: everything after it either commits together or disappears together.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["client", "api"] },
        { kind: "flow", at: 0.15, duration: 0.5, edges: ["c-a"], packets: 2, label: "POST /transfer" },
        { kind: "variable", at: 0.3, name: "amount", value: 50 },
        { kind: "source", at: 0.2, path: "transfer.sql", lines: [1, 1] },
      ],
      source: { path: "transfer.sql", lines: [1, 1] },
    },
    {
      id: "update",
      title: "The first UPDATE runs inside the transaction",
      body: "The service sends the debit to the database. The change is applied and written to the write-ahead log, but not committed yet.",
      insight: "A transaction is private until commit — other readers still see the old balance.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "db", "log"] },
        { kind: "flow", at: 0.1, duration: 0.4, edges: ["a-d"], packets: 1, label: "UPDATE account 1" },
        { kind: "transform", at: 0.45, description: "balance 100 → 50", input: { account: 1, balance: 100 }, output: { account: 1, balance: 50 } },
        { kind: "flow", at: 0.55, duration: 0.3, edges: ["d-l"], packets: 1, label: "WAL record" },
        { kind: "state", at: 0.3, node: "db", state: "in transaction" },
        { kind: "source", at: 0.55, path: "transfer.sql", lines: [2, 2] },
      ],
      source: { path: "transfer.sql", lines: [2, 2] },
    },
    {
      id: "check",
      title: "The check fails",
      body: "The service checks the rule balance >= 0 for the second account. With this amount it would go negative, so the check is false.",
      insight: "The condition is evaluated inside the transaction, before anything is made permanent.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api"] },
        { kind: "branch", at: 0.2, condition: "balance >= 0", taken: false },
        { kind: "variable", at: 0.25, name: "balance", value: -10 },
        { kind: "flow", at: 0.3, duration: 0.35, edges: ["d-a"], packets: 1, label: "ERROR" },
        { kind: "source", at: 0.4, path: "transfer.sql", lines: [4, 4] },
      ],
      source: { path: "transfer.sql", lines: [4, 4] },
    },
    {
      id: "rollback",
      title: "The transaction rolls back",
      body: "Because the check failed, the service sends ROLLBACK. Every change from this transaction is undone; the accounts are exactly where they started.",
      insight: "A rollback is what makes a failed multi-step change safe — nothing halfway is left behind.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "db"] },
        { kind: "flow", at: 0.1, duration: 0.4, edges: ["a-d"], packets: 1, label: "ROLLBACK" },
        { kind: "state", at: 0.5, node: "db", state: "rolled back" },
        { kind: "object", at: 0.55, title: "account 1", fields: [{ name: "balance", value: 100, type: "int" }, { name: "updated", value: false, type: "bool" }] },
        { kind: "text", at: 0.8, text: "No partial change is visible to anyone." },
      ],
    },
    {
      id: "retry",
      title: "Retry with a valid amount",
      body: "The service retries with an amount the check accepts. The update is applied again and this time the check is true.",
      insight: "Retrying after a rollback starts from a clean slate, not from the failed state.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "db", "log"] },
        { kind: "variable", at: 0.1, name: "amount", value: 20 },
        { kind: "branch", at: 0.35, condition: "balance >= 0", taken: true },
        { kind: "flow", at: 0.45, duration: 0.35, edges: ["a-d"], packets: 1, label: "UPDATE account 2" },
        { kind: "flow", at: 0.6, duration: 0.3, edges: ["d-l"], packets: 1, label: "WAL record" },
        { kind: "state", at: 0.4, node: "db", state: "in transaction" },
        { kind: "source", at: 0.5, path: "transfer.sql", lines: [3, 3] },
      ],
      source: { path: "transfer.sql", lines: [3, 3] },
    },
    {
      id: "commit",
      title: "The transaction commits",
      body: "Both updates are now valid, so the service sends COMMIT. The log is flushed and the change becomes visible to everyone.",
      insight: "COMMIT is the single moment the whole transaction takes effect.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "db", "log"] },
        { kind: "flow", at: 0.1, duration: 0.35, edges: ["a-d"], packets: 1, label: "COMMIT" },
        { kind: "state", at: 0.45, node: "db", state: "committed" },
        { kind: "flow", at: 0.5, duration: 0.3, edges: ["d-a"], packets: 1, label: "OK" },
        { kind: "transform", at: 0.6, description: "100 → 80", input: { account: 1, balance: 100 }, output: { account: 1, balance: 80 } },
        { kind: "source", at: 0.5, path: "transfer.sql", lines: [5, 5] },
      ],
      source: { path: "transfer.sql", lines: [5, 5] },
    },
    {
      id: "respond",
      title: "The client gets the response",
      body: "The service replies with the result. The client can now read the committed balances.",
      insight: "Only after commit does the second UPDATE become visible outside the transaction.",
      actions: [
        { kind: "highlight", at: 0, nodes: ["api", "client"] },
        { kind: "flow", at: 0.2, duration: 0.5, edges: ["a-c"], packets: 2, label: "200 OK" },
        { kind: "object", at: 0.5, title: "accounts", fields: [{ name: "account 1", value: 80, type: "int" }, { name: "account 2", value: 20, type: "int" }] },
      ],
      assessment: {
        question: "Nothing was written to disk during the rollback. What happened to the first UPDATE's change?",
        options: ["It stayed applied", "It was discarded when the transaction rolled back", "It was moved to the WAL permanently"],
        correct: 1,
        explanation: "A rollback discards every change made since BEGIN, even though the WAL had recorded them.",
      },
    },
  ],
};
