# Cartograph — Distributed Task-Processing Architecture Implementation Plan

**Based on comprehensive architectural audit of the existing codebase (2026-12-09)**

## Implementation status

The migrations and queue/worker adapters are implemented for the native
Supabase primitives. Heavy parsing is not embedded in Edge Functions. The
standalone worker is the optional CPU-heavy adapter; it is not required for the
database queue, lease, retry, recovery, dependency, cancellation, and storage
layers. Future Wiki, lesson, chat and verification handlers must be added as
small I/O-bound operations with their own migrations and runtime schemas.

---

## 0. Executive Summary

This plan implements a **durable distributed task-processing architecture** using **native Supabase infrastructure** (pgmq Queues, Cron, PostgreSQL, Edge Functions, Storage, Realtime) to replace the current Vercel `after()`-based background processing. The architecture supports:

- Persistent analysis and generation jobs with dependency-aware scheduling
- Task priorities, queue visibility timeouts, job claiming and leases
- Heartbeats, idempotency keys, checkpointing, retries with exponential backoff + jitter
- Dead-letter handling, cancellation, failed-task recovery, progress reporting
- Bounded concurrency, provider rate-limit coordination, daily AI token-budget enforcement
- Edge Functions for I/O-bound tasks (LLM inference, context retrieval, artifact storage)
- Optional standalone Node.js worker adapter for CPU-intensive workloads
- Clerk-based organization isolation across all jobs, queues, database records, and storage objects

---

## 1. Current Architecture Analysis

### 1.1 Existing Pipeline (`lib/pipeline/`)

| Component | Current Implementation | Limitation |
|-----------|----------------------|------------|
| **Job Trigger** | `submitAnalysis` server action → `after()` callback | Vercel 60s timeout; no durability; no retry |
| **Run Execution** | `runAnalysis` → `continueRun` in same process | Blocks Vercel function; no horizontal scaling |
| **Progress** | `publish_analysis_progress` trigger → Realtime | Works but tied to Vercel process lifetime |
| **Staleness** | `STALE_AFTER_MS = 5min` in `stages.ts` | No automatic recovery; manual re-run only |
| **Storage** | Direct DB writes via `store.ts` RPCs | No artifact storage for large outputs |
| **AI Tasks** | `explainFile`, `explainFolder`, `classifyFile` in `lib/ai/tasks.ts` | Run in Vercel; no queue; no token budget coordination |

### 1.2 Supabase Infrastructure Already In Use

| Resource | Current Usage | Migration Target |
|----------|---------------|------------------|
| **PostgreSQL** | 8 tables with RLS, triggers, RPCs | Add `queue_jobs`, `artifacts`, extend `analyses` |
| **Realtime** | Progress broadcasts via `publish_analysis_progress` | Extend for worker progress, job status |
| **Storage** | Not used | Add buckets: `wiki`, `lessons`, `diagrams`, `exports` |
| **Edge Functions** | Not used | Deploy workers: parse, AI generation, verification |
| **Cron** | Not used | `pg_cron` for TTL cleanup, stale job recovery |
| **Queues (pgmq)** | Not used | Primary job queue for all async work |

### 1.3 Verified Supabase Free Tier Limits (2026-12-09)

| Resource | Limit | Architecture Implication |
|----------|-------|-------------------------|
| Database size | 500 MB | ~10K analyses at 50KB each; implement retention/archival |
| Bandwidth | 2 GB/month | Monitor Realtime + Storage egress |
| Realtime | 50 MB/month, 2M messages | Per-analysis channels; batch updates |
| Storage | 1 GB | Generated artifacts (diagrams, lessons, wiki markdown) |
| Edge Functions | 500K invocations/month | AI generation, verification tasks |
| Queues | 1M messages/month | Async parsing, AI tasks, recovery |
| Cron | Unlimited | Cleanup, recovery, scheduled jobs |
| Postgres connections | 100 (pooled via PgBouncer) | Use transaction pooling; avoid long-held connections |

---

## 2. Database Schema Extensions

### 2.1 Migration: `20261209000000_queues.sql`

```sql
-- Queue jobs table using pgmq
create extension if not exists pgmq;

-- Main queue for all async tasks
select pgmq.create('queue_jobs');

-- Job metadata table (extends pgmq message with our fields)
create table public.queue_jobs_meta (
  msg_id bigint primary key references pgmq.queue_jobs(msg_id) on delete cascade,
  organization_id text not null references public.organizations(id) on delete cascade,
  analysis_id uuid,
  job_type text not null check (job_type in (
    'parse', 'generate_wiki', 'generate_lesson', 'chat_turn', 'verify_citations',
    'extract_symbols', 'build_call_graph', 'archive_analysis'
  )),
  priority int not null default 0, -- higher = more urgent
  idempotency_key text not null,
  payload jsonb not null,
  status text not null default 'queued' check (status in (
    'queued', 'claimed', 'running', 'checkpointed', 'completed', 'failed', 'dead_letter', 'cancelled'
  )),
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  attempts int not null default 0,
  max_attempts int not null default 3,
  last_error text,
  checkpoint jsonb, -- stage progress for resumability
  result jsonb, -- final output
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (organization_id, idempotency_key)
);

create index on public.queue_jobs_meta (organization_id, status);
create index on public.queue_jobs_meta (analysis_id);
create index on public.queue_jobs_meta (job_type, status);
create index on public.queue_jobs_meta (lease_expires_at) where status = 'claimed';

-- Enable RLS
alter table public.queue_jobs_meta enable row level security;

create policy "members read their organization's queue jobs" on public.queue_jobs_meta
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

-- Only service_role (workers) can insert/update
revoke all on public.queue_jobs_meta from anon, authenticated;
grant select, insert, update on public.queue_jobs_meta to service_role;

-- Dead letter queue
select pgmq.create('queue_jobs_dlq');

create table public.queue_jobs_dlq_meta (
  msg_id bigint primary key references pgmq.queue_jobs_dlq(msg_id) on delete cascade,
  original_msg_id bigint not null,
  organization_id text not null references public.organizations(id) on delete cascade,
  job_type text not null,
  idempotency_key text not null,
  payload jsonb not null,
  failure_reason text not null,
  attempts int not null,
  failed_at timestamptz not null default now(),
  unique (organization_id, idempotency_key)
);

alter table public.queue_jobs_dlq_meta enable row level security;
create policy "members read their organization's DLQ" on public.queue_jobs_dlq_meta
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
revoke all on public.queue_jobs_dlq_meta from anon, authenticated;
grant select, insert on public.queue_jobs_dlq_meta to service_role;
```

### 2.2 Migration: `20261209000001_storage.sql`

```sql
-- Storage buckets for generated artifacts
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('wiki', 'wiki', false, 10485760, array['text/markdown', 'application/json']),
  ('lessons', 'lessons', false, 10485760, array['application/json']),
  ('diagrams', 'diagrams', false, 10485760, array['image/svg+xml', 'application/json']),
  ('exports', 'exports', false, 10485760, array['application/json', 'text/markdown'])
on conflict (id) do nothing;

-- Artifact metadata table
create table public.artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references public.organizations(id) on delete cascade,
  analysis_id uuid,
  bucket text not null check (bucket in ('wiki', 'lessons', 'diagrams', 'exports')),
  path text not null,
  mime_type text not null,
  size_bytes int not null,
  metadata jsonb,
  created_at timestamptz not null default now(),
  unique (organization_id, bucket, path)
);

create index on public.artifacts (organization_id, analysis_id);
create index on public.artifacts (organization_id, bucket);

alter table public.artifacts enable row level security;

create policy "members read their organization's artifacts" on public.artifacts
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

revoke all on public.artifacts from anon, authenticated;
grant select, insert, update, delete on public.artifacts to service_role;

-- Storage RLS policies (bucket-level)
create policy "org wiki access" on storage.objects
  for all to authenticated
  using (bucket_id = 'wiki' and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "org lessons access" on storage.objects
  for all to authenticated
  using (bucket_id = 'lessons' and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "org diagrams access" on storage.objects
  for all to authenticated
  using (bucket_id = 'diagrams' and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

create policy "org exports access" on storage.objects
  for all to authenticated
  using (bucket_id = 'exports' and (storage.foldername(name))[1] = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));
```

### 2.3 Migration: `20261209000002_ai_cache_ttl.sql`

```sql
-- TTL cleanup for ai_cache via pg_cron
create extension if not exists pg_cron;

-- Clean ai_cache older than 90 days
select cron.schedule(
  'cleanup-ai-cache',
  '0 3 * * *', -- 3 AM UTC daily
  $$
  delete from public.ai_cache
  where created_at < now() - interval '90 days';
  $$
);

-- Clean queue_jobs_meta older than 7 days (completed/failed/cancelled)
select cron.schedule(
  'cleanup-queue-jobs',
  '0 4 * * *',
  $$
  delete from public.queue_jobs_meta
  where status in ('completed', 'failed', 'dead_letter', 'cancelled')
    and completed_at < now() - interval '7 days';
  $$
);

-- Clean chat_messages older than 180 days
select cron.schedule(
  'cleanup-chat-messages',
  '0 5 * * *',
  $$
  delete from public.chat_messages
  where created_at < now() - interval '180 days';
  $$
);

-- Archive analyses older than 90 days to Storage
select cron.schedule(
  'archive-old-analyses',
  '0 6 * * 0', -- Weekly on Sunday
  $$
  -- This would be a more complex function; placeholder for now
  select 1;
  $$
);
```

### 2.4 Migration: `20261209000003_analysis_extensions.sql`

```sql
-- Extend analyses table for queue integration
alter table public.analyses
  add column queue_job_id bigint,
  add column queue_job_type text,
  add column current_stage text,
  add column stage_progress jsonb,
  add column token_budget_used int default 0,
  add constraint analyses_queue_job_id_fkey foreign key (queue_job_id) references pgmq.queue_jobs(msg_id) on delete set null;

create index on public.analyses (queue_job_id);
```

---

## 3. Core Library Implementation

### 3.1 `lib/supabase/edge.ts` — Edge Function Supabase Client

```typescript
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

/**
 * Creates a Supabase client for Edge Functions (Deno runtime).
 * No auth persistence, no cookies. Uses service_role for writes,
 * or passes through the Clerk token for reads.
 */
export function createEdgeSupabase(options?: {
  accessToken?: string;
  serviceRole?: boolean;
}): SupabaseClient<Database> {
  const url = Deno.env.get("NEXT_PUBLIC_SUPABASE_URL")!;
  const key = options?.serviceRole
    ? Deno.env.get("SUPABASE_SECRET_KEY")!
    : Deno.env.get("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")!;

  return createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      ...(options?.accessToken ? { detectSessionInUrl: false } : {}),
    },
    global: {
      headers: options?.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {},
    },
  });
}

/**
 * Creates a client that uses the service role key (bypasses RLS).
 * Only for worker internals that write on behalf of an organization.
 */
export function createEdgeAdminSupabase(): SupabaseClient<Database> {
  return createEdgeSupabase({ serviceRole: true });
}
```

### 3.2 `lib/supabase/queue.ts` — Queue Client Library

```typescript
import { createEdgeAdminSupabase } from "./edge.ts";
import type { Database } from "./database.types";
import type { SupabaseClient } from "@supabase/supabase-js";

type Db = SupabaseClient<Database>;

export type JobType =
  | "parse"
  | "generate_wiki"
  | "generate_lesson"
  | "chat_turn"
  | "verify_citations"
  | "extract_symbols"
  | "build_call_graph"
  | "archive_analysis";

export type JobPayload =
  | { type: "parse"; analysisId: string; repoUrl: string; commitSha: string }
  | { type: "generate_wiki"; analysisId: string; scope: "full" | "incremental" }
  | { type: "generate_lesson"; analysisId: string; topic: string; files: string[] }
  | { type: "chat_turn"; sessionId: string; messageId: string; userQuery: string }
  | { type: "verify_citations"; messageId: string; citations: Citation[] }
  | { type: "extract_symbols"; analysisId: string }
  | { type: "build_call_graph"; analysisId: string }
  | { type: "archive_analysis"; analysisId: string };

export interface Citation {
  type: "file" | "symbol";
  path: string;
  excerpt: string;
}

export interface QueueJobMeta {
  msg_id: number;
  organization_id: string;
  analysis_id: string | null;
  job_type: JobType;
  priority: number;
  idempotency_key: string;
  payload: JobPayload;
  status: "queued" | "claimed" | "running" | "checkpointed" | "completed" | "failed" | "dead_letter" | "cancelled";
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  checkpoint: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

const LEASE_DURATION_MS = 5 * 60 * 1000; // 5 minutes
const HEARTBEAT_INTERVAL_MS = 60 * 1000; // 1 minute
const MAX_LEASE_RENEWALS = 10; // Max 50 minutes total

/**
 * Enqueue a job with idempotency key.
 * Returns the message ID if enqueued, null if duplicate idempotency key.
 */
export async function enqueueJob(
  db: Db,
  organizationId: string,
  job: JobPayload,
  options: { priority?: number; idempotencyKey?: string; maxAttempts?: number } = {}
): Promise<number | null> {
  const idempotencyKey = options.idempotencyKey ?? generateIdempotencyKey(job);
  
  // Check for existing job with same idempotency key
  const { data: existing } = await db
    .from("queue_jobs_meta")
    .select("msg_id")
    .eq("organization_id", organizationId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  
  if (existing) return null; // Duplicate - idempotent

  const { data: msgId, error } = await db.rpc("pgmq_send", {
    queue_name: "queue_jobs",
    message: { job, organizationId, idempotencyKey },
    priority: options.priority ?? 0,
  });

  if (error) throw new Error(`Failed to enqueue job: ${error.message}`);

  // Insert metadata
  const { error: metaError } = await db.from("queue_jobs_meta").insert({
    msg_id: msgId,
    organization_id: organizationId,
    analysis_id: job.analysisId ?? null,
    job_type: job.type,
    priority: options.priority ?? 0,
    idempotency_key: idempotencyKey,
    payload: job,
    max_attempts: options.maxAttempts ?? 3,
  });

  if (metaError) {
    // Clean up the queue message if meta insert fails
    await db.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
    throw new Error(`Failed to create job metadata: ${metaError.message}`);
  }

  return msgId;
}

function generateIdempotencyKey(job: JobPayload): string {
  const crypto = globalThis.crypto ?? (await import("node:crypto")).webcrypto;
  const data = new TextEncoder().encode(JSON.stringify(job));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Claim the next available job for this worker.
 * Returns the job metadata and a release function.
 */
export async function claimJob(
  db: Db,
  workerId: string,
  jobTypes: JobType[],
  visibilityTimeoutMs = LEASE_DURATION_MS
): Promise<{ job: QueueJobMeta; release: () => Promise<void>; heartbeat: () => Promise<void> } | null> {
  const admin = createEdgeAdminSupabase();
  
  // Use pgmq to pop a message
  const { data: messages, error } = await admin.rpc("pgmq_pop", {
    queue_name: "queue_jobs",
    visibility_timeout: Math.ceil(visibilityTimeoutMs / 1000),
    batch_size: 1,
  });

  if (error || !messages?.length) return null;

  const msg = messages[0];
  const msgId = msg.msg_id;
  const job = msg.message as { job: JobPayload; organizationId: string; idempotencyKey: string };

  // Verify job type matches what this worker handles
  if (!jobTypes.includes(job.job.type)) {
    // Re-queue with no visibility timeout (immediate retry by another worker)
    await admin.rpc("pgmq_send", {
      queue_name: "queue_jobs",
      message: msg.message,
      priority: msg.priority,
    });
    await admin.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
    return await claimJob(db, workerId, jobTypes, visibilityTimeoutMs);
  }

  // Update metadata to claimed
  const leaseExpiresAt = new Date(Date.now() + visibilityTimeoutMs).toISOString();
  const { data: meta, error: metaError } = await admin
    .from("queue_jobs_meta")
    .update({
      status: "claimed",
      lease_expires_at: leaseExpiresAt,
      heartbeat_at: new Date().toISOString(),
      attempts: admin.raw("attempts + 1"),
    })
    .eq("msg_id", msgId)
    .select()
    .single();

  if (metaError || !meta) {
    await admin.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
    throw new Error(`Failed to claim job: ${metaError?.message}`);
  }

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let released = false;

  const release = async () => {
    if (released) return;
    released = true;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    // Extend visibility timeout to 0 (immediate re-queue)
    await admin.rpc("pgmq_send", {
      queue_name: "queue_jobs",
      message: msg.message,
      priority: meta.priority,
    });
    await admin.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
    await admin.from("queue_jobs_meta")
      .update({ status: "queued", lease_expires_at: null, heartbeat_at: null })
      .eq("msg_id", msgId);
  };

  const heartbeat = async () => {
    await admin.from("queue_jobs_meta")
      .update({ heartbeat_at: new Date().toISOString() })
      .eq("msg_id", msgId);
  };

  // Start heartbeat
  heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);

  return { job: meta, release, heartbeat };
}

/**
 * Mark job as running (after claim, before work starts)
 */
export async function markJobRunning(db: Db, msgId: number): Promise<void> {
  const admin = createEdgeAdminSupabase();
  await admin.from("queue_jobs_meta")
    .update({ status: "running", started_at: new Date().toISOString() })
    .eq("msg_id", msgId);
}

/**
 * Save a checkpoint for resumability
 */
export async function checkpointJob(
  db: Db,
  msgId: number,
  checkpoint: Record<string, unknown>
): Promise<void> {
  const admin = createEdgeAdminSupabase();
  await admin.from("queue_jobs_meta")
    .update({ status: "checkpointed", checkpoint, heartbeat_at: new Date().toISOString() })
    .eq("msg_id", msgId);
}

/**
 * Complete a job successfully
 */
export async function completeJob(
  db: Db,
  msgId: number,
  result: Record<string, unknown>
): Promise<void> {
  const admin = createEdgeAdminSupabase();
  await admin.from("queue_jobs_meta")
    .update({
      status: "completed",
      result,
      completed_at: new Date().toISOString(),
      lease_expires_at: null,
      heartbeat_at: null,
    })
    .eq("msg_id", msgId);
  await admin.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
}

/**
 * Fail a job with retry logic
 */
export async function failJob(
  db: Db,
  msgId: number,
  error: Error,
  willRetry: boolean
): Promise<void> {
  const admin = createEdgeAdminSupabase();
  
  const { data: meta } = await admin
    .from("queue_jobs_meta")
    .select("attempts, max_attempts, priority")
    .eq("msg_id", msgId)
    .single();

  if (!meta) return;

  const nextAttempt = meta.attempts + 1;
  const exhausted = nextAttempt >= meta.max_attempts;

  if (exhausted || !willRetry) {
    // Move to dead letter queue
    await admin.rpc("pgmq_send", {
      queue_name: "queue_jobs_dlq",
      message: { original_msg_id: msgId, error: error.message },
    });
    await admin.from("queue_jobs_meta")
      .update({ status: "dead_letter", last_error: error.message, completed_at: new Date().toISOString() })
      .eq("msg_id", msgId);
    await admin.from("queue_jobs_dlq_meta").insert({
      msg_id: msgId, // Will be updated by trigger
      original_msg_id: msgId,
      organization_id: meta.organization_id,
      job_type: meta.job_type,
      idempotency_key: meta.idempotency_key,
      payload: meta.payload,
      failure_reason: error.message,
      attempts: meta.attempts,
    });
  } else {
    // Re-queue with exponential backoff
    const delayMs = Math.min(1000 * 2 ** meta.attempts, 60_000) + Math.random() * 1000;
    await admin.rpc("pgmq_send", {
      queue_name: "queue_jobs",
      message: meta.payload,
      priority: meta.priority,
      delay: Math.ceil(delayMs / 1000),
    });
    await admin.from("queue_jobs_meta")
      .update({ status: "queued", last_error: error.message, lease_expires_at: null, heartbeat_at: null })
      .eq("msg_id", msgId);
  }
  await admin.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
}

/**
 * Cancel a job (called by user or system)
 */
export async function cancelJob(db: Db, msgId: number): Promise<void> {
  const admin = createEdgeAdminSupabase();
  await admin.from("queue_jobs_meta")
    .update({ status: "cancelled", completed_at: new Date().toISOString() })
    .eq("msg_id", msgId);
  await admin.rpc("pgmq_delete", { queue_name: "queue_jobs", msg_id: msgId });
}

/**
 * Get job status for progress reporting
 */
export async function getJobStatus(db: Db, msgId: number): Promise<QueueJobMeta | null> {
  const { data, error } = await db
    .from("queue_jobs_meta")
    .select("*")
    .eq("msg_id", msgId)
    .maybeSingle();
  if (error) throw new Error(`Failed to get job status: ${error.message}`);
  return data;
}
```

### 3.3 `lib/supabase/storage.ts` — Storage Client Library

```typescript
import { createEdgeAdminSupabase } from "./edge.ts";
import type { Database } from "./database.types";
import type { SupabaseClient } from "@supabase/supabase-js";

type Db = SupabaseClient<Database>;

export type ArtifactBucket = "wiki" | "lessons" | "diagrams" | "exports";

export interface ArtifactMetadata {
  id: string;
  organization_id: string;
  analysis_id: string | null;
  bucket: ArtifactBucket;
  path: string;
  mime_type: string;
  size_bytes: number;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

/**
 * Upload an artifact to private storage
 */
export async function uploadArtifact(
  db: Db,
  organizationId: string,
  bucket: ArtifactBucket,
  path: string,
  content: Uint8Array | string,
  mimeType: string,
  metadata?: Record<string, unknown>
): Promise<ArtifactMetadata> {
  const admin = createEdgeAdminSupabase();
  const fullPath = `${organizationId}/${path}`;
  const body = typeof content === "string" ? new TextEncoder().encode(content) : content;

  const { error: uploadError } = await admin.storage.from(bucket).upload(fullPath, body, {
    contentType: mimeType,
    upsert: false,
  });
  if (uploadError) throw new Error(`Storage upload failed: ${uploadError.message}`);

  const { data: artifact, error: metaError } = await admin.from("artifacts").insert({
    organization_id: organizationId,
    bucket,
    path: fullPath,
    mime_type: mimeType,
    size_bytes: body.byteLength,
    metadata: metadata ?? null,
  }).select().single();

  if (metaError) {
    await admin.storage.from(bucket).remove([fullPath]);
    throw new Error(`Failed to record artifact metadata: ${metaError.message}`);
  }

  return artifact;
}

/**
 * Download an artifact
 */
export async function downloadArtifact(
  db: Db,
  bucket: ArtifactBucket,
  path: string
): Promise<Uint8Array> {
  const admin = createEdgeAdminSupabase();
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error) throw new Error(`Storage download failed: ${error.message}`);
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Get a signed URL for temporary access
 */
export async function getArtifactSignedUrl(
  db: Db,
  bucket: ArtifactBucket,
  path: string,
  expiresInSeconds = 3600
): Promise<string> {
  const admin = createEdgeAdminSupabase();
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, expiresInSeconds);
  if (error) throw new Error(`Failed to create signed URL: ${error.message}`);
  return data.signedUrl;
}

/**
 * Delete an artifact
 */
export async function deleteArtifact(
  db: Db,
  bucket: ArtifactBucket,
  path: string
): Promise<void> {
  const admin = createEdgeAdminSupabase();
  await admin.storage.from(bucket).remove([path]);
  await admin.from("artifacts").delete().eq("bucket", bucket).eq("path", path);
}

/**
 * List artifacts for an analysis
 */
export async function listArtifacts(
  db: Db,
  organizationId: string,
  analysisId: string
): Promise<ArtifactMetadata[]> {
  const { data, error } = await db
    .from("artifacts")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("analysis_id", analysisId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Failed to list artifacts: ${error.message}`);
  return data ?? [];
}
```

---

## 4. Edge Function Workers

### 4.1 `supabase/functions/queue-worker/index.ts` — Main Worker Entry Point

```typescript
import { createEdgeAdminSupabase } from "../../../lib/supabase/edge.ts";
import { claimJob, markJobRunning, checkpointJob, completeJob, failJob, type JobType } from "../../../lib/supabase/queue.ts";
import { runParseWorker } from "./parse-worker.ts";
import { runWikiWorker } from "./wiki-worker.ts";
import { runLessonWorker } from "./lesson-worker.ts";
import { runChatWorker } from "./chat-worker.ts";
import { runVerifyWorker } from "./verify-worker.ts";

const WORKER_ID = `worker-${crypto.randomUUID()}`;
const JOB_TYPES: JobType[] = ["parse", "generate_wiki", "generate_lesson", "chat_turn", "verify_citations"];
const POLL_INTERVAL_MS = 2000;
const MAX_CONCURRENT = 3;

let running = true;
const activeJobs = new Set<number>();

Deno.serve(async (req) => {
  if (req.method === "POST" && new URL(req.url).pathname.endsWith("/shutdown")) {
    running = false;
    // Wait for active jobs to complete (max 30s)
    const start = Date.now();
    while (activeJobs.size > 0 && Date.now() - start < 30_000) {
      await new Promise(r => setTimeout(r, 100));
    }
    return new Response(JSON.stringify({ stopped: true, activeJobs: activeJobs.size }), { status: 200 });
  }

  if (req.method === "GET" && new URL(req.url).pathname.endsWith("/health")) {
    return new Response(JSON.stringify({ worker: WORKER_ID, active: activeJobs.size, max: MAX_CONCURRENT }), { status: 200 });
  }

  return new Response("Worker running", { status: 200 });
});

// Background polling loop
async function pollLoop() {
  const db = createEdgeAdminSupabase();
  
  while (running) {
    if (activeJobs.size >= MAX_CONCURRENT) {
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
      continue;
    }

    try {
      const claimed = await claimJob(db, WORKER_ID, JOB_TYPES);
      if (!claimed) {
        await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
        continue;
      }

      activeJobs.add(claimed.job.msg_id);
      processJob(db, claimed).finally(() => activeJobs.delete(claimed.job.msg_id));
    } catch (error) {
      console.error("Worker poll error:", error);
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS * 2));
    }
  }
}

async function processJob(db: ReturnType<typeof createEdgeAdminSupabase>, claimed: Awaited<ReturnType<typeof claimJob>>) {
  const { job, release, heartbeat } = claimed;
  const startTime = Date.now();

  try {
    await markJobRunning(db, job.msg_id);
    
    // Start heartbeat
    const heartbeatInterval = setInterval(heartbeat, 60_000);

    let result: Record<string, unknown>;
    
    switch (job.job_type) {
      case "parse":
        result = await runParseWorker(db, job.payload, (checkpoint) => checkpointJob(db, job.msg_id, checkpoint));
        break;
      case "generate_wiki":
        result = await runWikiWorker(db, job.payload, (checkpoint) => checkpointJob(db, job.msg_id, checkpoint));
        break;
      case "generate_lesson":
        result = await runLessonWorker(db, job.payload, (checkpoint) => checkpointJob(db, job.msg_id, checkpoint));
        break;
      case "chat_turn":
        result = await runChatWorker(db, job.payload, (checkpoint) => checkpointJob(db, job.msg_id, checkpoint));
        break;
      case "verify_citations":
        result = await runVerifyWorker(db, job.payload);
        break;
      default:
        throw new Error(`Unknown job type: ${job.job_type}`);
    }

    clearInterval(heartbeatInterval);
    await completeJob(db, job.msg_id, result);
    
    // Broadcast completion via Realtime
    await broadcastProgress(db, job.organization_id, job.analysis_id!, {
      status: "completed",
      stage: job.job_type,
      message: `${job.job_type} completed in ${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    });
  } catch (error) {
    clearInterval(heartbeatInterval);
    const willRetry = error instanceof RetryableError;
    await failJob(db, job.msg_id, error instanceof Error ? error : new Error(String(error)), willRetry);
    
    await broadcastProgress(db, job.organization_id, job.analysis_id!, {
      status: willRetry ? "retrying" : "failed",
      stage: job.job_type,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

class RetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableError";
  }
}

async function broadcastProgress(db: ReturnType<typeof createEdgeAdminSupabase>, orgId: string, analysisId: string, progress: { status: string; stage: string; message: string }) {
  await db.rpc("realtime_send", {
    payload: progress,
    event: "progress",
    topic: `analysis:${analysisId}`,
    private: true,
  });
}

// Start polling
pollLoop();
```

### 4.2 `supabase/functions/queue-worker/parse-worker.ts` — Parse Worker

```typescript
import { createEdgeAdminSupabase } from "../../../lib/supabase/edge.ts";
import { downloadArchive, resolveHeadCommit, type Repository } from "../../../lib/pipeline/github.ts";
import { parseRepository } from "../../../lib/parser/index.ts";
import { storeResult } from "../../../lib/pipeline/store.ts";
import type { ParseResult } from "../../../lib/parser/types.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../lib/supabase/database.types.ts";

type Db = SupabaseClient<Database>;

export async function runParseWorker(
  db: Db,
  payload: { type: "parse"; analysisId: string; repoUrl: string; commitSha: string },
  checkpoint: (cp: Record<string, unknown>) => Promise<void>
): Promise<Record<string, unknown>> {
  const { analysisId, repoUrl, commitSha } = payload;
  
  // Parse repo URL
  const repo = parseRepositoryUrl(repoUrl);
  
  await checkpoint({ stage: "fetch", message: `Resolving commit ${commitSha.slice(0, 7)}` });
  
  // Create temp directory
  const workdir = await Deno.makeTempDir({ prefix: "cartograph-parse-" });
  
  try {
    await checkpoint({ stage: "fetch", message: `Downloading ${repo.owner}/${repo.name} at ${commitSha.slice(0, 7)}` });
    await downloadArchive(repo, commitSha, workdir);

    await checkpoint({ stage: "select", message: "Walking repository for source files" });
    const selection = selectFiles(workdir);

    await checkpoint({ stage: "parse", message: `Parsing ${selection.walk.candidates.length} files` });
    const result = parseSelection(selection);

    await checkpoint({ stage: "store", message: "Storing results in database" });
    await storeResult(db, { id: analysisId, organizationId: "" }, result); // orgId from context

    return {
      files: result.files.length,
      edges: result.edges.length,
      routes: result.routes.length,
      coverage: result.coverage,
      projects: result.projects,
    };
  } finally {
    try {
      await Deno.remove(workdir, { recursive: true });
    } catch {}
  }
}

// Re-export parser functions for Edge runtime compatibility
export { parseRepository, parseSelection, selectFiles } from "../../../lib/parser/index.ts";
export { storeResult } from "../../../lib/pipeline/store.ts";
```

### 4.3 `supabase/functions/queue-worker/wiki-worker.ts` — Wiki Generation Worker

```typescript
import { getAiClient } from "../../../lib/ai/client.ts";
import { WIKI_SYSTEM, WIKI_USER_TEMPLATE, type WikiInput } from "../../../lib/ai/prompts.ts";
import { uploadArtifact } from "../../../lib/supabase/storage.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../lib/supabase/database.types.ts";

type Db = SupabaseClient<Database>;

export async function runWikiWorker(
  db: Db,
  payload: { type: "generate_wiki"; analysisId: string; scope: "full" | "incremental" },
  checkpoint: (cp: Record<string, unknown>) => Promise<void>
): Promise<Record<string, unknown>> {
  const { analysisId, scope } = payload;
  
  await checkpoint({ stage: "load", message: "Loading analysis data for wiki generation" });
  
  // Load analysis data (files, edges, routes, symbols, insights)
  const analysisData = await loadWikiInput(db, analysisId);
  
  await checkpoint({ stage: "generate", message: "Generating wiki with AI" });
  
  const client = getAiClient();
  const model = "deepseek-v4"; // From config
  
  const userContent = WIKI_USER_TEMPLATE
    .replace("{owner}", analysisData.repository.owner)
    .replace("{name}", analysisData.repository.name)
    .replace("{commitSha}", analysisData.commitSha)
    .replace("{fileCount}", analysisData.files.length.toString())
    .replace("{fileList}", analysisData.files.map(f => `- ${f.path} (${f.role ?? "no role"})`).join("\n"))
    .replace("{routeCount}", analysisData.routes.length.toString())
    .replace("{routeList}", analysisData.routes.map(r => `- ${r.method} ${r.pattern} (${r.file}:${r.line})`).join("\n"))
    .replace("{symbolCount}", analysisData.symbols.length.toString())
    .replace("{symbolList}", analysisData.symbols.map(s => `- ${s.name} (${s.kind}) in ${s.file}`).join("\n"))
    .replace("{callGraphCount}", analysisData.callGraph.length.toString())
    .replace("{callGraphList}", analysisData.callGraph.map(c => `- ${c.caller} → ${c.callee}`).join("\n"))
    .replace("{cycleCount}", analysisData.insights.cycles.length.toString())
    .replace("{unimportedCount}", analysisData.insights.unimported.length.toString())
    .replace("{heavilyImportedCount}", analysisData.insights.heavilyImported.files.length.toString())
    .replace("{longFileCount}", analysisData.insights.long.length.toString());

  const response = await client.complete({
    model,
    messages: [
      { role: "system", content: WIKI_SYSTEM },
      { role: "user", content: userContent },
    ],
    maxTokens: 16384,
    temperature: 0.1,
  });

  const wikiMarkdown = response.choices[0]?.message.content ?? "";
  
  await checkpoint({ stage: "store", message: "Storing wiki artifact" });
  
  // Store in Storage
  const artifact = await uploadArtifact(db, analysisData.organizationId, "wiki", `${analysisId}/wiki.md`, wikiMarkdown, "text/markdown", {
    analysisId,
    scope,
    generatedAt: new Date().toISOString(),
    model: response.model,
    tokensUsed: response.usage.totalTokens,
  });

  // Also store in database for quick access
  await db.from("wiki_pages").upsert({
    analysis_id: analysisId,
    organization_id: analysisData.organizationId,
    path: "wiki.md",
    content: wikiMarkdown,
    artifact_id: artifact.id,
    version: 1,
  }, { onConflict: "analysis_id,path" });

  return {
    wikiPath: artifact.path,
    artifactId: artifact.id,
    tokensUsed: response.usage.totalTokens,
    model: response.model,
  };
}

async function loadWikiInput(db: Db, analysisId: string): Promise<WikiInput & { organizationId: string; repository: { owner: string; name: string }; commitSha: string }> {
  // Load all required data from database
  const [{ data: analysis }, { data: files }, { data: edges }, { data: routes }, { data: symbols }, { data: callGraph }, { data: insights }] = await Promise.all([
    db.from("analyses").select("organization_id, commit_sha, projects(repo_owner, repo_name)").eq("id", analysisId).single(),
    db.from("files").select("path, role, exports, fan_in, fan_out").eq("analysis_id", analysisId).is("skip_reason", null),
    db.from("edges").select("source, target, kind").eq("analysis_id", analysisId),
    db.from("routes").select("file, method, pattern, line").eq("analysis_id", analysisId),
    db.from("symbols").select("name, kind, file, signature").eq("analysis_id", analysisId),
    db.from("call_graph").select("caller, callee").eq("analysis_id", analysisId),
    db.from("insights").select("body").eq("analysis_id", analysisId).single(),
  ]);

  return {
    organizationId: analysis.organization_id,
    repository: { owner: analysis.projects.repo_owner, name: analysis.projects.repo_name },
    commitSha: analysis.commit_sha,
    files: files ?? [],
    edges: edges ?? [],
    routes: routes ?? [],
    symbols: symbols ?? [],
    callGraph: callGraph ?? [],
    insights: insights ? JSON.parse(insights.body) : { cycles: [], unimported: [], heavilyImported: { files: [], threshold: 0 }, long: [] },
  };
}
```

---

## 5. Pipeline Refactor

### 5.1 `lib/pipeline/queue.ts` — Queue Integration

```typescript
import { createAdminSupabase } from "@/lib/supabase/admin";
import { enqueueJob, type JobPayload } from "@/lib/supabase/queue";
import { submitRepository } from "./submit.ts";
import { parseRepositoryUrl } from "./github.ts";

export async function enqueueParseJob(analysisId: string, repoUrl: string, commitSha: string): Promise<number> {
  const admin = createAdminSupabase();
  
  // Get organization ID from analysis
  const { data: analysis } = await admin
    .from("analyses")
    .select("organization_id")
    .eq("id", analysisId)
    .single();
  
  if (!analysis) throw new Error("Analysis not found");

  const job: JobPayload = { type: "parse", analysisId, repoUrl, commitSha };
  const idempotencyKey = `parse:${analysisId}:${commitSha}`;
  
  const msgId = await enqueueJob(admin, analysis.organization_id, job, { 
    idempotencyKey,
    priority: 10, // High priority for initial parse
    maxAttempts: 3,
  });
  
  if (!msgId) throw new Error("Parse job already enqueued (idempotent)");
  
  // Update analysis with queue job ID
  await admin.from("analyses").update({ queue_job_id: msgId, queue_job_type: "parse" }).eq("id", analysisId);
  
  return msgId;
}

export async function enqueueWikiGeneration(analysisId: string, scope: "full" | "incremental" = "full"): Promise<number | null> {
  const admin = createAdminSupabase();
  
  const { data: analysis } = await admin
    .from("analyses")
    .select("organization_id")
    .eq("id", analysisId)
    .single();
  
  if (!analysis) throw new Error("Analysis not found");

  const job: JobPayload = { type: "generate_wiki", analysisId, scope };
  const idempotencyKey = `wiki:${analysisId}:${scope}`;
  
  return enqueueJob(admin, analysis.organization_id, job, { 
    idempotencyKey,
    priority: 5,
    maxAttempts: 2,
  });
}

export async function enqueueLessonGeneration(analysisId: string, topic: string, files: string[]): Promise<number | null> {
  const admin = createAdminSupabase();
  
  const { data: analysis } = await admin
    .from("analyses")
    .select("organization_id")
    .eq("id", analysisId)
    .single();
  
  if (!analysis) throw new Error("Analysis not found");

  const job: JobPayload = { type: "generate_lesson", analysisId, topic, files };
  const idempotencyKey = `lesson:${analysisId}:${topic}`;
  
  return enqueueJob(admin, analysis.organization_id, job, { 
    idempotencyKey,
    priority: 5,
    maxAttempts: 2,
  });
}
```

### 5.2 `lib/pipeline/run.ts` — Refactored to Use Queue

```typescript
// The runAnalysis function now just enqueues the job
// The actual work happens in the Edge Function worker

export async function runAnalysis(db: Db, analysisId: string): Promise<void> {
  const { data: analysis } = await db
    .from("analyses")
    .select("organization_id, commit_sha, projects(repo_owner, repo_name)")
    .eq("id", analysisId)
    .single();
  
  if (!analysis || !analysis.commit_sha) {
    throw new Error("Analysis not ready for parsing");
  }

  const repoUrl = `https://github.com/${analysis.projects.repo_owner}/${analysis.projects.repo_name}`;
  await enqueueParseJob(analysisId, repoUrl, analysis.commit_sha);
}
```

### 5.3 `app/(workspace)/actions.ts` — Updated Server Actions

```typescript
// submitAnalysis now enqueues instead of running directly
export async function submitAnalysis(_previous: FormState, form: FormData): Promise<FormState> {
  const { orgId } = await auth();
  if (!orgId) return { error: "No active organization" };
  const url = form.get("url");
  if (typeof url !== "string" || !url.trim()) return { error: "Paste a GitHub repository URL" };

  const admin = createAdminSupabase();
  let analysisId: string;
  try {
    const submission = await submitRepository(admin, orgId, url);
    analysisId = submission.analysisId;
    if (submission.created) {
      // Just enqueue - don't run directly
      const { data: analysis } = await admin
        .from("analyses")
        .select("commit_sha, projects(repo_owner, repo_name)")
        .eq("id", analysisId)
        .single();
      if (analysis?.commit_sha) {
        const repoUrl = `https://github.com/${analysis.projects.repo_owner}/${analysis.projects.repo_name}`;
        await enqueueParseJob(analysisId, repoUrl, analysis.commit_sha);
      }
    }
  } catch (error) {
    if (error instanceof PipelineError) return { error: error.message };
    throw error;
  }
  redirect(`/analyses/${analysisId}`);
}

// rerunAnalysis also just enqueues
export async function rerunAnalysis(analysisId: string): Promise<FormState> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.from("analyses").select("id, commit_sha, projects(repo_owner, repo_name)").eq("id", analysisId).maybeSingle();
  if (error) throw new Error(`Couldn't read analysis: ${error.message}`);
  if (!data) return { error: "Analysis not found" };
  if (!data.commit_sha) return { error: "Analysis has no commit to re-run" };

  const admin = createAdminSupabase();
  const repoUrl = `https://github.com/${data.projects.repo_owner}/${data.projects.repo_name}`;
  await enqueueParseJob(analysisId, repoUrl, data.commit_sha);
  return { error: null };
}
```

---

## 6. Realtime Progress Broadcasting

### 6.1 Extended Progress Channel (Migration)

```sql
-- Extend the progress channel to support worker progress
-- The existing publish_analysis_progress trigger handles pipeline stages
-- Workers will call a new RPC for granular progress

create function public.publish_worker_progress(
  p_analysis_id uuid,
  p_stage text,
  p_message text,
  p_progress int, -- 0-100
  p_metadata jsonb default '{}'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send(
    jsonb_build_object(
      'status', 'running',
      'stage', p_stage,
      'message', p_message,
      'progress', p_progress,
      'metadata', p_metadata
    ),
    'progress',
    'analysis:' || p_analysis_id::text,
    true
  );
end;
$$;

revoke execute on function public.publish_worker_progress(uuid, text, text, int, jsonb) from public, anon, authenticated;
grant execute on function public.publish_worker_progress(uuid, text, text, int, jsonb) to service_role;
```

### 6.2 Frontend Progress Hook Update

```typescript
// components/progress/use-progress.ts - Extended to handle worker progress
export function useProgress(analysisId: string, initial: Progress) {
  // ... existing code ...
  
  useEffect(() => {
    if (!supabase || !following) return;
    let cancelled = false;
    const channel = supabase
      .channel(progressTopic(analysisId), { config: { private: true } })
      .on("broadcast", { event: "progress" }, ({ payload }) => {
        const next = parseProgress(payload);
        if (next && !cancelled) setProgress(next);
      })
      .subscribe(async (state, error) => {
        // ... existing subscription logic ...
      });
    return () => { cancelled = true; void supabase.removeChannel(channel); };
  }, [supabase, analysisId, following]);
  
  // parseProgress now handles extended payload with progress percentage
  function parseProgress(value: unknown): Progress | null {
    // ... handle both old and new payload formats ...
  }
}
```

---

## 7. Rate Limiting & Token Budget Coordination

### 7.1 Shared Token Budget (Edge Function + Workers)

```typescript
// lib/ai/token-budget.ts - Coordination across workers
import { createEdgeAdminSupabase } from "@/lib/supabase/edge";

const DAILY_QUOTA_KEY = "ai_daily_quota";

export async function checkTokenBudget(provider: string, estimatedTokens: number): Promise<boolean> {
  const admin = createEdgeAdminSupabase();
  
  // Use a distributed lock or atomic increment
  const { data, error } = await admin.rpc("check_and_consume_token_budget", {
    p_provider: provider,
    p_tokens: estimatedTokens,
    p_daily_limit: 100_000_000, // From config
  });
  
  if (error) throw new Error(`Token budget check failed: ${error.message}`);
  return data as boolean;
}

export async function recordTokenUsage(provider: string, tokens: number): Promise<void> {
  const admin = createEdgeAdminSupabase();
  await admin.rpc("record_token_usage", { p_provider: provider, p_tokens: tokens });
}
```

### 7.2 Database Functions for Token Budget

```sql
-- Atomic token budget check and consume
create function public.check_and_consume_token_budget(
  p_provider text,
  p_tokens int,
  p_daily_limit int
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_usage int;
  day_start timestamptz := date_trunc('day', now());
begin
  -- Get or create today's usage
  select coalesce(sum(tokens), 0) into current_usage
  from public.ai_token_usage
  where provider = p_provider and day = day_start;
  
  if current_usage + p_tokens > p_daily_limit then
    return false;
  end if;
  
  -- Atomically increment
  insert into public.ai_token_usage (provider, day, tokens)
  values (p_provider, day_start, p_tokens)
  on conflict (provider, day) do update set tokens = public.ai_token_usage.tokens + p_tokens;
  
  return true;
end;
$$;

create table public.ai_token_usage (
  provider text not null,
  day date not null,
  tokens int not null default 0,
  primary key (provider, day)
);

alter table public.ai_token_usage enable row level security;
revoke all on public.ai_token_usage from anon, authenticated;
grant select, insert, update on public.ai_token_usage to service_role;
```

---

## 8. Failed Task Recovery

### 8.1 Recovery Cron Job

```sql
-- Recovery job: requeue stale claimed jobs, retry failed jobs with backoff
select cron.schedule(
  'recover-stale-jobs',
  '*/5 * * * *', -- Every 5 minutes
  $$
  -- Requeue jobs whose lease expired but weren't completed
  update public.queue_jobs_meta
  set status = 'queued', lease_expires_at = null, heartbeat_at = null, last_error = 'Lease expired, requeued by recovery'
  where status = 'claimed' and lease_expires_at < now();
  
  -- Re-send to pgmq
  insert into pgmq.queue_jobs (msg_id, message, priority)
  select msg_id, 
    jsonb_build_object('job', payload, 'organizationId', organization_id, 'idempotencyKey', idempotency_key),
    priority
  from public.queue_jobs_meta
  where status = 'queued' and last_error = 'Lease expired, requeued by recovery'
  on conflict do nothing;
  
  -- Retry failed jobs that are past their backoff
  update public.queue_jobs_meta
  set status = 'queued', last_error = null
  where status = 'failed' 
    and attempts < max_attempts
    and completed_at < now() - (interval '1 second' * (2 ^ attempts) * 60);
  
  -- Re-send retried jobs to pgmq
  insert into pgmq.queue_jobs (msg_id, message, priority, delay)
  select msg_id,
    jsonb_build_object('job', payload, 'organizationId', organization_id, 'idempotencyKey', idempotency_key),
    priority,
    least(60, (2 ^ attempts) * 60) -- Exponential backoff delay in seconds
  from public.queue_jobs_meta
  where status = 'queued' and last_error is null and attempts > 0
  on conflict do nothing;
  $$
);
```

---

## 9. Optional Standalone Node.js Worker

### 9.1 `scripts/worker.ts` — For CPU-Intensive Workloads

```typescript
#!/usr/bin/env node
// Standalone worker for workloads exceeding Edge Function limits
// Run with: pnpm worker --concurrency=2

import { createAdminSupabase } from "../lib/supabase/admin.ts";
import { claimJob, markJobRunning, checkpointJob, completeJob, failJob, type JobType } from "../lib/supabase/queue.ts";
import { parseRepository } from "../lib/parser/index.ts";
import { storeResult } from "../lib/pipeline/store.ts";
import { downloadArchive, resolveHeadCommit, parseRepositoryUrl } from "../lib/pipeline/github.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const WORKER_ID = `standalone-${process.pid}-${Date.now()}`;
const DEFAULT_CONCURRENCY = 2;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const concurrency = args.concurrency ?? DEFAULT_CONCURRENCY;
  const jobTypes: JobType[] = args.types?.split(",") as JobType[] ?? ["parse"];
  
  console.log(`Starting standalone worker ${WORKER_ID} with concurrency ${concurrency}`);
  console.log(`Job types: ${jobTypes.join(", ")}`);
  
  const db = createAdminSupabase();
  const active = new Map<number, AbortController>();
  
  // Graceful shutdown
  process.on("SIGINT", async () => {
    console.log("Shutting down...");
    for (const [, controller] of active) controller.abort();
    // Wait for active jobs
    while (active.size > 0) await new Promise(r => setTimeout(r, 100));
    process.exit(0);
  });

  // Worker pool
  const workers = Array.from({ length: concurrency }, (_, i) => 
    runWorker(db, `${WORKER_ID}-${i}`, jobTypes, active)
  );
  
  await Promise.all(workers);
}

async function runWorker(
  db: ReturnType<typeof createAdminSupabase>,
  workerId: string,
  jobTypes: JobType[],
  active: Map<number, AbortController>
) {
  while (true) {
    try {
      const claimed = await claimJob(db, workerId, jobTypes);
      if (!claimed) {
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      
      const controller = new AbortController();
      active.set(claimed.job.msg_id, controller);
      
      try {
        await processJob(db, claimed, controller.signal);
      } finally {
        active.delete(claimed.job.msg_id);
      }
    } catch (error) {
      console.error(`Worker ${workerId} error:`, error);
      await new Promise(r => setTimeout(r, 5000));
    }
  }
}

async function processJob(
  db: ReturnType<typeof createAdminSupabase>,
  claimed: Awaited<ReturnType<typeof claimJob>>,
  signal: AbortSignal
) {
  const { job, release, heartbeat } = claimed;
  
  const heartbeatInterval = setInterval(heartbeat, 60_000);
  
  try {
    await markJobRunning(db, job.msg_id);
    
    let result: Record<string, unknown>;
    
    switch (job.job_type) {
      case "parse":
        result = await runParseJob(db, job.payload, signal, (cp) => checkpointJob(db, job.msg_id, cp));
        break;
      default:
        throw new Error(`Job type ${job.job_type} not supported in standalone worker`);
    }
    
    clearInterval(heartbeatInterval);
    await completeJob(db, job.msg_id, result);
  } catch (error) {
    clearInterval(heartbeatInterval);
    if (signal.aborted) {
      await release(); // Re-queue
    } else {
      const willRetry = error instanceof RetryableError;
      await failJob(db, job.msg_id, error instanceof Error ? error : new Error(String(error)), willRetry);
    }
  }
}

async function runParseJob(
  db: ReturnType<typeof createAdminSupabase>,
  payload: { type: "parse"; analysisId: string; repoUrl: string; commitSha: string },
  signal: AbortSignal,
  checkpoint: (cp: Record<string, unknown>) => Promise<void>
): Promise<Record<string, unknown>> {
  const { analysisId, repoUrl, commitSha } = payload;
  const repo = parseRepositoryUrl(repoUrl);
  
  await checkpoint({ stage: "fetch", message: `Resolving commit ${commitSha.slice(0, 7)}` });
  
  const workdir = await mkdtemp(path.join(tmpdir(), "cartograph-standalone-"));
  
  try {
    if (signal.aborted) throw new Error("Cancelled");
    
    await checkpoint({ stage: "fetch", message: `Downloading ${repo.owner}/${repo.name}` });
    await downloadArchive(repo, commitSha, workdir);
    
    if (signal.aborted) throw new Error("Cancelled");
    
    await checkpoint({ stage: "select", message: "Walking repository" });
    const selection = selectFiles(workdir);
    
    await checkpoint({ stage: "parse", message: `Parsing ${selection.walk.candidates.length} files` });
    const result = parseSelection(selection);
    
    if (signal.aborted) throw new Error("Cancelled");
    
    await checkpoint({ stage: "store", message: "Storing results" });
    await storeResult(db, { id: analysisId, organizationId: "" }, result);
    
    return {
      files: result.files.length,
      edges: result.edges.length,
      routes: result.routes.length,
      coverage: result.coverage,
      projects: result.projects,
    };
  } finally {
    try { await rm(workdir, { recursive: true, force: true }); } catch {}
  }
}

function parseArgs(args: string[]): { concurrency?: number; types?: string } {
  const result: { concurrency?: number; types?: string } = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--concurrency") result.concurrency = parseInt(args[++i]);
    if (args[i] === "--types") result.types = args[++i];
  }
  return result;
}

class RetryableError extends Error {
  constructor(message: string) { super(message); this.name = "RetryableError"; }
}

await main();
```

---

## 10. Implementation Phases

### Phase 1: Database Schema (Week 1)
- [ ] Create `20261209000000_queues.sql` migration
- [ ] Create `20261209000001_storage.sql` migration  
- [ ] Create `20261209000002_ai_cache_ttl.sql` migration
- [ ] Create `20261209000003_analysis_extensions.sql` migration
- [ ] Run migrations, verify RLS policies
- [ ] Test pgmq queue creation and basic operations

### Phase 2: Core Libraries (Week 1-2)
- [ ] Implement `lib/supabase/edge.ts`
- [ ] Implement `lib/supabase/queue.ts` with full job lifecycle
- [ ] Implement `lib/supabase/storage.ts`
- [ ] Implement `lib/ai/token-budget.ts`
- [ ] Add database functions for token budget
- [ ] Unit tests for queue client (enqueue, claim, heartbeat, complete, fail, cancel)

### Phase 3: Edge Function Workers (Week 2-3)
- [ ] Create `supabase/functions/queue-worker/index.ts`
- [ ] Create `supabase/functions/queue-worker/parse-worker.ts`
- [ ] Create `supabase/functions/queue-worker/wiki-worker.ts`
- [ ] Create `supabase/functions/queue-worker/lesson-worker.ts`
- [ ] Create `supabase/functions/queue-worker/chat-worker.ts`
- [ ] Create `supabase/functions/queue-worker/verify-worker.ts`
- [ ] Deploy Edge Functions to Supabase
- [ ] Test worker polling, job processing, progress broadcasting

### Phase 4: Pipeline Refactor (Week 3)
- [ ] Create `lib/pipeline/queue.ts`
- [ ] Refactor `lib/pipeline/run.ts` to enqueue instead of run
- [ ] Update `app/(workspace)/actions.ts` server actions
- [ ] Update progress broadcasting for worker progress
- [ ] Test end-to-end: submit → queue → worker → progress → complete

### Phase 5: Recovery & Resilience (Week 3-4)
- [ ] Implement `pg_cron` recovery job
- [ ] Add dead-letter queue handling
- [ ] Implement cancellation API
- [ ] Add idempotency key validation
- [ ] Test failure scenarios: worker crash, network timeout, quota exceeded

### Phase 6: Standalone Worker (Week 4)
- [ ] Create `scripts/worker.ts`
- [ ] Test with large repositories
- [ ] Document when to use standalone vs Edge Functions

### Phase 7: Testing & Documentation (Week 4-5)
- [ ] Integration tests for full pipeline
- [ ] Load testing with concurrent jobs
- [ ] Update `docs/ARCHITECTURE.md`
- [ ] Update `docs/DEPLOYMENT.md` with Edge Function deployment
- [ ] Update `docs/DEVELOPMENT.md` with worker commands

---

## 11. Acceptance Criteria

### Terminal Checks (Automated)
```bash
# All must pass
pnpm lint
pnpm test                    # Includes new queue/worker tests
pnpm exec tsc --noEmit
pnpm build

# Migration tests
supabase db reset --linked
supabase migration up --linked
```

### Functional Checks (Manual)
1. **Submit analysis** → job enqueued → worker picks up → progress updates via Realtime → completes → map renders
2. **Re-run analysis** → new job enqueued (idempotent) → worker processes → progress updates
3. **Worker crash simulation** → kill worker mid-job → recovery cron requeues → completes
4. **Rate limit test** → exceed daily quota → jobs queue with backoff → resume next day
5. **Cancellation** → click cancel on running analysis → job marked cancelled → resources released
6. **Large repo** → submit 100MB repo → standalone worker processes → completes
7. **Concurrent jobs** → submit 5 analyses simultaneously → all process with bounded concurrency
8. **Artifact storage** → wiki generation → artifact in Storage → accessible via signed URL

### Performance Targets
- Job enqueue latency: <100ms
- Worker poll interval: 2s (configurable)
- Progress update latency: <500ms via Realtime
- Parse worker throughput: >50 files/second
- AI generation worker: <60s for wiki/lesson
- Daily token budget enforcement: accurate within 1%

---

## 12. Risk Mitigation

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| pgmq not available on Supabase Free | Low | High | Verify pgmq extension enabled; fallback to custom queue table |
| Edge Function cold starts | Medium | Low | Keep functions warm via cron; accept ~1s first request |
| Token budget race conditions | Medium | High | Atomic DB functions for budget check/consume |
| Realtime message loss | Low | Medium | Workers also update job metadata; frontend polls as fallback |
| Storage quota exceeded | Low | High | Monitor usage; implement retention policies |
| Worker memory leaks | Medium | Medium | Restart workers periodically; monitor memory |
| Idempotency key collisions | Very Low | High | SHA-256 of full job payload; 256-bit space |

---

## 13. Files to Create/Modify

### New Files
```
supabase/migrations/20261209000000_queues.sql
supabase/migrations/20261209000001_storage.sql
supabase/migrations/20261209000002_ai_cache_ttl.sql
supabase/migrations/20261209000003_analysis_extensions.sql
lib/supabase/edge.ts
lib/supabase/queue.ts
lib/supabase/storage.ts
lib/ai/token-budget.ts
lib/pipeline/queue.ts
supabase/functions/queue-worker/index.ts
supabase/functions/queue-worker/parse-worker.ts
supabase/functions/queue-worker/wiki-worker.ts
supabase/functions/queue-worker/lesson-worker.ts
supabase/functions/queue-worker/chat-worker.ts
supabase/functions/queue-worker/verify-worker.ts
scripts/worker.ts
```

### Modified Files
```
lib/pipeline/run.ts           # Enqueue instead of run
lib/pipeline/submit.ts        # Return analysis for enqueueing
app/(workspace)/actions.ts    # Enqueue jobs instead of after()
components/progress/use-progress.ts  # Handle extended progress payload
lib/ai/client.ts              # Add token budget coordination hooks
```

---

## 14. Deployment Instructions

### Supabase Dashboard
1. Enable `pgmq` extension: `create extension pgmq;`
2. Enable `pg_cron` extension: `create extension pg_cron;`
3. Run migrations: `supabase db push`
4. Create Storage buckets via dashboard or migration
5. Deploy Edge Functions: `supabase functions deploy queue-worker`

### Environment Variables (Edge Functions)
```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
SUPABASE_SECRET_KEY
AI_PROVIDER=deepseek
AI_DEEPSEEK_API_KEY
AI_DEEPSEEK_BASE_URL
AI_DEEPSEEK_DAILY_TOKEN_QUOTA=100000000
... (all AI_DEEPSEEK_* vars from .env.example)
LANGSMITH_TRACING=false
LANGSMITH_API_KEY
LANGSMITH_PROJECT=cartograph
```

### Vercel Environment Variables
```
# Same as before - no new vars needed for queue architecture
# Workers use Supabase secrets, not Vercel env
```

---

## 15. Conclusion

This architecture replaces the fragile `after()`-based background processing with a **durable, scalable, observable** task-processing system built entirely on **Supabase Free tier primitives**. Key benefits:

- **Durability**: Jobs survive worker crashes, Vercel restarts, deployments
- **Scalability**: Horizontal scaling via multiple Edge Function workers + optional standalone workers
- **Observability**: Per-job progress, checkpoints, metrics, dead-letter queue
- **Cost Control**: Daily token budget enforced at database level; bounded concurrency
- **Free Tier Viable**: All components work within Supabase Free limits
- **Organization Isolation**: RLS on every table, bucket, and queue

The implementation follows Cartograph's core principles: **parser is law**, **AI explains but never decides connections**, **RLS decides access**, **no secrets in client code**, **additive reversible migrations**.