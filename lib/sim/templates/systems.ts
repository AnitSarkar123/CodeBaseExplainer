import type { SimFrame } from "../schema.ts";
import { InputError, boolOf, finish, fmt, num, textOf, type TemplateFn } from "./helpers.ts";

// Deterministic systems templates: request flows, transactions, queues,
// concurrency and async chains. All of them are illustrative — they model the
// shape of the behaviour, not any repository's real timing.

export const apiFlow: TemplateFn = (inputs) => {
  const endpoint = textOf(inputs, "endpoint", "GET /items");
  const signedIn = boolOf(inputs, "auth", false);
  const cached = boolOf(inputs, "cache", true);
  if (endpoint !== "GET /items" && endpoint !== "GET /admin") throw new InputError(`Unknown endpoint "${endpoint}".`);
  const needsAuth = endpoint === "GET /admin";

  const frames: SimFrame[] = [];
  frames.push({
    title: "Request leaves the client",
    narration: `The browser sends ${endpoint}. The handler is the first stop.`,
    activeNodes: ["client", "api"],
    activeEdges: ["request"],
    variables: [{ name: "method", value: "GET" }, { name: "path", value: endpoint }],
  });

  if (needsAuth) {
    if (!signedIn) {
      frames.push({
        title: "Authorization fails",
        narration: "/admin needs a signed-in user. Without a valid session the handler stops before doing any work.",
        activeNodes: ["api", "auth"],
        activeEdges: ["auth-check", "response"],
        branch: { condition: "session is valid", taken: false },
        nodeStates: { auth: "denied" },
      });
      frames.push({ title: "401 returned", narration: "The client receives 401 Unauthorized.", activeNodes: ["client"], variables: [{ name: "status", value: 401 }] });
      return finish(frames, "401 Unauthorized");
    }
    frames.push({
      title: "Authorization succeeds",
      narration: "The session is valid, so the request continues to the handler.",
      activeNodes: ["api", "auth"],
      activeEdges: ["auth-check"],
      branch: { condition: "session is valid", taken: true },
      nodeStates: { auth: "allowed" },
      variables: [{ name: "user", value: "ada" }],
    });
  }

  if (cached) {
    frames.push({
      title: "Cache hit",
      narration: "The handler checks the cache first. The key is present, so the database is never touched.",
      activeNodes: ["api", "cache"],
      activeEdges: ["cache-read"],
      nodeStates: { cache: "hit" },
      branch: { condition: "cache has the key", taken: true },
      variables: [{ name: "cache", value: "hit" }],
    });
    frames.push({
      title: "200 from the cache",
      narration: "The cached JSON is returned to the client. One read, no query.",
      activeNodes: ["client"],
      activeEdges: ["response"],
      variables: [{ name: "status", value: 200 }, { name: "source", value: "cache" }],
    });
    return finish(frames, "200 OK (from cache)");
  }

  frames.push({
    title: "Cache miss",
    narration: "The handler asks the cache first, but the key is not there. Now it has to reach the source of truth.",
    activeNodes: ["api", "cache"],
    activeEdges: ["cache-read"],
    nodeStates: { cache: "miss" },
    branch: { condition: "cache has the key", taken: false },
    variables: [{ name: "cache", value: "miss" }],
  });
  frames.push({
    title: "Query the database",
    narration: "The handler runs the query and receives the rows.",
    activeNodes: ["api", "db"],
    activeEdges: ["db-query"],
    variables: [{ name: "query", value: `select … from ${endpoint.includes("admin") ? "admin" : "items"}` }],
  });
  frames.push({
    title: "Fill the cache and respond",
    narration: "The rows are written back to the cache and returned to the client with 200.",
    activeNodes: ["api", "cache", "client"],
    activeEdges: ["response"],
    nodeStates: { cache: "warm" },
    variables: [{ name: "status", value: 200 }, { name: "source", value: "database" }],
    calculation: "200 OK",
  });
  return finish(frames, "200 OK (from database)");
};

export const dbTransaction: TemplateFn = (inputs) => {
  const balance = Math.max(0, Math.round(num(inputs, "balance", 100)));
  const amount = Math.max(0, Math.round(num(inputs, "amount", 60)));
  const after = balance - amount;
  const frames: SimFrame[] = [];
  frames.push({
    title: "Start a transfer",
    narration: `Move ${amount} out of an account that holds ${balance}.`,
    activeNodes: ["api"],
    variables: [{ name: "balance", value: balance }, { name: "amount", value: amount }],
  });
  frames.push({
    title: "BEGIN",
    narration: "The transaction opens. Nothing is visible outside it until COMMIT.",
    activeNodes: ["api", "db"],
    activeEdges: ["query"],
    nodeStates: { db: "in transaction" },
  });
  frames.push({
    title: "UPDATE balance",
    narration: `Set balance = ${balance} − ${amount} = ${after}. The change is staged inside the transaction.`,
    activeNodes: ["db", "log"],
    activeEdges: ["wal"],
    variables: [{ name: "balance", value: after }, { name: "amount", value: amount }],
    calculation: `${balance} − ${amount} = ${after}`,
    formula: "balance = balance − amount",
    nodeStates: { db: "in transaction" },
  });
  const ok = after >= 0;
  frames.push({
    title: "Check the constraint",
    narration: ok ? `balance = ${after} ≥ 0, so the check passes.` : `balance = ${after} < 0, so the check fails.`,
    activeNodes: ["api"],
    branch: { condition: "balance >= 0", taken: ok },
    variables: [{ name: "balance", value: after }, { name: "valid", value: ok }],
  });
  if (!ok) {
    frames.push({
      title: "ROLLBACK",
      narration: "The transaction is rolled back: every staged change is discarded and the original balance stands.",
      activeNodes: ["db", "api"],
      activeEdges: ["query"],
      nodeStates: { db: "rolled back" },
      variables: [{ name: "balance", value: balance }],
    });
    return finish(frames, `Rolled back — balance is still ${balance}`);
  }
  frames.push({
    title: "COMMIT",
    narration: "The change is valid, so the transaction commits and is now visible to everyone.",
    activeNodes: ["db", "log", "api"],
    activeEdges: ["wal"],
    nodeStates: { db: "committed" },
    variables: [{ name: "balance", value: after }],
  });
  return finish(frames, `Committed — balance is now ${after}`);
};

export const queueProcess: TemplateFn = (inputs) => {
  const jobs = Math.max(1, Math.min(5, Math.round(num(inputs, "jobs", 3))));
  const failJob = Math.round(num(inputs, "failJob", 2));
  const maxAttempts = Math.max(1, Math.min(3, Math.round(num(inputs, "maxAttempts", 2))));
  const frames: SimFrame[] = [];
  const queue: number[] = [];
  frames.push({
    title: "Publish jobs",
    narration: `The producer enqueues ${jobs} job${jobs === 1 ? "" : "s"} and returns immediately.`,
    activeNodes: ["producer", "queue"],
    activeEdges: ["publish"],
    variables: [{ name: "queued", value: jobs }],
  });
  for (let job = 1; job <= jobs; job++) queue.push(job);
  frames.push({
    title: "Jobs waiting",
    narration: `Queue holds ${jobs} job${jobs === 1 ? "" : "s"}. A worker claims one at a time.`,
    activeNodes: ["queue"],
    variables: [{ name: "queue", value: [...queue] }],
  });

  let completed = 0;
  let deadLettered = 0;
  for (let job = 1; job <= jobs; job++) {
    queue.shift();
    const willFail = failJob === job;
    frames.push({
      title: `Claim job ${job}`,
      narration: willFail ? `Job ${job} is claimed. This one will fail while processing.` : `Job ${job} is claimed and begins processing.`,
      activeNodes: ["queue", "worker"],
      activeEdges: ["claim"],
      variables: [{ name: "job", value: job }, { name: "queue", value: [...queue] }],
    });
    if (!willFail) {
      frames.push({
        title: `Ack job ${job}`,
        narration: "The write succeeds, the worker acknowledges the job, and the queue deletes it.",
        activeNodes: ["worker", "db", "queue"],
        activeEdges: ["insert", "ack"],
        variables: [{ name: "completed", value: ++completed }],
      });
      continue;
    }
    let attempts = 0;
    let dead = false;
    while (attempts < maxAttempts) {
      attempts += 1;
      frames.push({
        title: `Attempt ${attempts} fails`,
        narration: attempts < maxAttempts
          ? `The handler throws. The worker puts the job back for retry (attempt ${attempts} of ${maxAttempts}).`
          : `The handler throws again and the retry budget (${maxAttempts}) is spent.`,
        activeNodes: ["worker"],
        activeEdges: ["retry"],
        branch: { condition: "attempts < maxAttempts", taken: attempts < maxAttempts },
        variables: [{ name: "attempts", value: attempts }, { name: "maxAttempts", value: maxAttempts }],
      });
    }
    dead = attempts >= maxAttempts;
    if (dead) {
      deadLettered += 1;
      frames.push({
        title: `Dead-letter job ${job}`,
        narration: "The worker moves the job to the dead-letter queue so it cannot loop forever.",
        activeNodes: ["worker", "dlq"],
        activeEdges: ["dead-letter"],
        variables: [{ name: "deadLettered", value: deadLettered }],
      });
    }
  }
  frames.push({
    title: "Queue drained",
    narration: `${completed} job${completed === 1 ? "" : "s"} completed and ${deadLettered} dead-lettered.`,
    activeNodes: ["queue", "worker"],
    variables: [{ name: "completed", value: completed }, { name: "deadLettered", value: deadLettered }],
  });
  return finish(frames, `${completed} completed, ${deadLettered} dead-lettered`);
};

export const concurrency: TemplateFn = (inputs) => {
  const tasks = Math.max(2, Math.min(6, Math.round(num(inputs, "tasks", 4))));
  const workers = Math.max(1, Math.min(3, Math.round(num(inputs, "workers", 2))));
  const frames: SimFrame[] = [];
  let next = 1;
  const running: Array<number | null> = new Array(workers).fill(null);
  const done: number[] = [];
  let tick = 0;
  frames.push({
    title: "Start the workers",
    narration: `A simplified scheduler gives ${tasks} tasks to ${workers} worker${workers === 1 ? "" : "s"}. Each worker can run one task at a time.`,
    activeNodes: ["scheduler", "worker"],
    variables: [{ name: "tasks", value: tasks }, { name: "workers", value: workers }],
  });
  while (done.length < tasks && tick < tasks + workers + 2) {
    tick += 1;
    const assigned: number[] = [];
    for (let index = 0; index < workers; index++) {
      if (running[index] === null && next <= tasks) {
        running[index] = next;
        assigned.push(next);
        next += 1;
      }
    }
    frames.push({
      title: `Tick ${tick}: assign work`,
      narration: assigned.length > 0 ? `The scheduler hands out task${assigned.length === 1 ? "" : "s"} ${assigned.join(", ")}.` : "No worker is free; the tasks keep running.",
      activeNodes: ["scheduler", "worker"],
      activeEdges: ["assign"],
      loop: { iteration: tick, of: tasks + workers },
      variables: [{ name: "running", value: running.map((task) => (task === null ? null : `task ${task}`)) }],
    });
    frames.push({
      title: `Tick ${tick}: finish`,
      narration: "Every task that started this tick completes before the next tick begins (a deliberately simplified model).",
      activeNodes: ["worker"],
      activeEdges: ["complete"],
      variables: [{ name: "done", value: [...done, ...running.filter((task): task is number => task !== null)] }],
    });
    for (let index = 0; index < workers; index++) {
      if (running[index] !== null) {
        done.push(running[index] as number);
        running[index] = null;
      }
    }
  }
  frames.push({
    title: "All tasks done",
    narration: `Completion order under this simplified scheduler: tasks ${done.join(", ")}.`,
    activeNodes: ["scheduler"],
    variables: [{ name: "done", value: [...done] }],
  });
  return finish(frames, `completed ${done.length} of ${tasks} tasks in ${tick} ticks`);
};

export const asyncChain: TemplateFn = (inputs) => {
  const failAt = textOf(inputs, "failAt", "none");
  const stages = ["fetch", "parse", "render"];
  if (failAt !== "none" && !stages.includes(failAt)) throw new InputError(`Unknown failure stage "${failAt}".`);
  const frames: SimFrame[] = [];
  frames.push({ title: "Call the chain", narration: "An async function starts and returns a pending promise.", activeNodes: ["caller"] });
  let failed = false;
  for (const stage of stages) {
    if (failed) break;
    frames.push({
      title: `await ${stage}()`,
      narration: `The function suspends at "await ${stage}()" — other code could run while it waits.`,
      activeNodes: ["caller", stage],
      activeEdges: [`await-${stage}`],
      branch: { condition: `${stage} succeeds`, taken: failAt !== stage },
    });
    if (failAt === stage) {
      failed = true;
      frames.push({
        title: `${stage}() rejects`,
        narration: `The promise rejects. The error skips the rest of the happy path and jumps to the nearest catch.`,
        activeNodes: ["caller"],
        activeEdges: ["catch"],
        error: `${stage}() failed`,
        variables: [{ name: "error", value: `${stage}() failed` }],
      });
    } else {
      frames.push({
        title: `${stage}() resolves`,
        narration: `The promise fulfils and the function resumes with the value.`,
        activeNodes: [stage],
        variables: [{ name: `${stage}Result`, value: `${stage} ok` }],
      });
    }
  }
  frames.push({
    title: failed ? "Caught" : "Resolved",
    narration: failed ? "The catch handler receives the error and returns a fallback." : "The chain finished: the promise fulfils with the final value.",
    activeNodes: ["caller"],
    output: failed ? `error: ${failAt}() failed` : "ok",
  });
  return finish(frames, failed ? `error: ${failAt}() failed` : "ok");
};

export const MAX_BALANCE = 500;
export const formatAmount = (value: number) => fmt(value);
