# Distributed task deployment

## Supabase

1. Apply migrations in filename order from `supabase/migrations/`.
2. Set `SUPABASE_SECRET_KEY` only in server and Edge environments.
3. Set `WORKER_SECRET` to a random value and give the same value to Cron or the
   authenticated internal worker caller.
4. Deploy `supabase/functions/queue-worker/` as `queue-worker`.
5. Realtime is provided by the existing `analysis:*` private channel. Storage
   objects remain private under `<organization>/<analysis>/`.

The queue Edge Function is an internal, request-scoped entry point. It performs
no background polling and no CPU-heavy parsing. Heavy parse jobs run through
the optional standalone Node worker:

```text
pnpm worker -- --concurrency=2 --types=parse
```

The standalone worker needs `NEXT_PUBLIC_SUPABASE_URL`,
`SUPABASE_SECRET_KEY`, and outbound network access to GitHub.

## Cron and recovery

The migration schedules stale-lease recovery and bounded retention cleanup.
Supabase pg_cron calls PostgreSQL directly for recovery and cleanup. Do not
schedule overlapping Edge consumers; each invocation claims at most one bounded
batch and exits.

Use the Worker Secret only for internal worker invocation. Never put
`SUPABASE_SECRET_KEY` or `WORKER_SECRET` in a `NEXT_PUBLIC_*` variable.

## Vercel

Set Clerk and Supabase variables listed in `.env.example`. Vercel Hobby limits
request duration and concurrent execution; repository parsing must stay bounded
and can be moved to the standalone worker. Generated AI work should use one
I/O-bound Edge task or a bounded API request, not a background loop.

Provider concurrency and the database-backed token budget must be enforced
before an AI call. `reserveAiTokenBudget` and `recordAiTokenUsage` provide the
database coordination primitives.
