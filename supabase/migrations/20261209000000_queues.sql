-- Durable async task processing on native Supabase primitives.
--
-- Two stores, one purpose each:
--   * pgmq.queue_jobs holds the message so a crash cannot lose it.
--   * public.queue_jobs_meta holds the state pgmq does not model: priority,
--     lease, attempts, checkpoint, result, idempotency.
--
-- Claiming is done against queue_jobs_meta with "for update skip locked", not
-- against pgmq.read(). pgmq.read() has no id filter and its visibility timeout
-- applies to every message it returns, so using it to claim one job would hide
-- an arbitrary batch of unrelated jobs from other consumers. The message is
-- deleted from pgmq the moment its meta row is leased; the meta row is the real
-- queue from then on.
--
-- Every consumer is request-scoped: claim a bounded number of jobs, process
-- them, return. Nothing loops in the background.

create extension if not exists pgmq;

do $$
begin
  if not exists (select 1 from pgmq.meta where queue_name = 'queue_jobs') then
    perform pgmq.create('queue_jobs');
  end if;
  if not exists (select 1 from pgmq.meta where queue_name = 'queue_jobs_dlq') then
    perform pgmq.create('queue_jobs_dlq');
  end if;
end $$;

-- No foreign key into pgmq.queue_jobs: pgmq deletes that row on read/archive, so
-- a key here would cascade away the history we keep on purpose. msg_id is a
-- plain bigint that happens to match a message id.
create table public.queue_jobs_meta (
  msg_id bigint primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  analysis_id uuid references public.analyses(id) on delete cascade,
  job_type text not null check (job_type in (
    'parse', 'generate_wiki', 'generate_lesson', 'chat_turn', 'verify_citations',
    'extract_symbols', 'build_call_graph', 'archive_analysis'
  )),
  priority int not null default 0,
  idempotency_key text not null,
  payload jsonb not null,
  status text not null default 'queued' check (status in (
    'queued', 'claimed', 'running', 'checkpointed', 'completed', 'failed', 'dead_letter', 'cancelled'
  )),
  -- Doubles as "do not claim before this time" for delayed and requeued jobs.
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  attempts int not null default 0,
  max_attempts int not null default 3,
  last_error text,
  checkpoint jsonb,
  result jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (organization_id, idempotency_key)
);

create index queue_jobs_meta_org_status_idx on public.queue_jobs_meta (organization_id, status);
create index queue_jobs_meta_analysis_idx on public.queue_jobs_meta (analysis_id);
create index queue_jobs_meta_type_status_idx on public.queue_jobs_meta (job_type, status);
create index queue_jobs_meta_claimable_idx on public.queue_jobs_meta (priority desc, created_at)
  where status = 'queued';
create index queue_jobs_meta_leased_idx on public.queue_jobs_meta (lease_expires_at)
  where status in ('claimed', 'running');

create table public.queue_job_dependencies (
  job_id bigint not null references public.queue_jobs_meta(msg_id) on delete cascade,
  depends_on_job_id bigint not null references public.queue_jobs_meta(msg_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (job_id, depends_on_job_id),
  constraint queue_job_dependencies_no_self check (job_id <> depends_on_job_id)
);

alter table public.queue_job_dependencies enable row level security;

revoke all on public.queue_job_dependencies from anon, authenticated;
grant select, insert, delete on public.queue_job_dependencies to service_role;

alter table public.queue_jobs_meta enable row level security;

-- A member may watch their own organization's jobs. Nobody writes through the
-- Data API; workers use service_role, which bypasses RLS.
create policy "members read their organization's queue jobs" on public.queue_jobs_meta
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

revoke all on public.queue_jobs_meta from anon, authenticated;
grant select, insert, update on public.queue_jobs_meta to service_role;

create table public.queue_jobs_dlq_meta (
  msg_id bigint primary key,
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

create policy "members read their organization's dead letters" on public.queue_jobs_dlq_meta
  for select to authenticated
  using (organization_id = (select coalesce(auth.jwt() -> 'o' ->> 'id', auth.jwt() ->> 'org_id')));

revoke all on public.queue_jobs_dlq_meta from anon, authenticated;
grant select, insert on public.queue_jobs_dlq_meta to service_role;

-- Enqueue one job. Atomic: the pgmq message and the meta row are written in the
-- same transaction. A repeated idempotency key returns the existing row instead
-- of a second job and the just-sent message is deleted again.
create function public.enqueue_job(
  p_organization_id text,
  p_job_type text,
  p_idempotency_key text,
  p_payload jsonb,
  p_analysis_id uuid default null,
  p_priority int default 0,
  p_delay_seconds int default 0,
  p_max_attempts int default 3
)
returns table (msg_id bigint, deduplicated boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.queue_jobs_meta;
  new_msg_id bigint;
begin
  select * into existing
  from public.queue_jobs_meta q
  where q.organization_id = p_organization_id and q.idempotency_key = p_idempotency_key;

  if existing.msg_id is not null then
    msg_id := existing.msg_id;
    deduplicated := true;
    return next;
    return;
  end if;

  select pgmq.send(
    'queue_jobs',
    jsonb_build_object(
      'organizationId', p_organization_id,
      'jobType', p_job_type,
      'idempotencyKey', p_idempotency_key
    ),
    greatest(p_delay_seconds, 0)
  ) into new_msg_id;

  insert into public.queue_jobs_meta (
    msg_id, organization_id, analysis_id, job_type, priority, idempotency_key,
    payload, max_attempts, lease_expires_at
  ) values (
    new_msg_id, p_organization_id, p_analysis_id, p_job_type, p_priority,
    p_idempotency_key, p_payload, p_max_attempts,
    case when p_delay_seconds > 0 then now() + make_interval(secs => p_delay_seconds) end
  );

  msg_id := new_msg_id;
  deduplicated := false;
  return next;
exception when unique_violation then
  -- Lost a race with a concurrent enqueue of the same key.
  perform pgmq.delete('queue_jobs', new_msg_id);
  select * into existing
  from public.queue_jobs_meta q
  where q.organization_id = p_organization_id and q.idempotency_key = p_idempotency_key;
  msg_id := existing.msg_id;
  deduplicated := true;
  return next;
end;
$$;

revoke execute on function public.enqueue_job(text, text, text, jsonb, uuid, int, int, int)
  from public, anon, authenticated;
grant execute on function public.enqueue_job(text, text, text, jsonb, uuid, int, int, int)
  to service_role;

-- Add one prerequisite edge. A self-edge and an edge that would leave the
-- requested job unclaimable for the wrong organization are rejected.
create function public.add_job_dependency(
  p_job_id bigint,
  p_depends_on_job_id bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_org text;
  dependency_org text;
begin
  if p_job_id = p_depends_on_job_id then
    return false;
  end if;

  select organization_id into job_org
  from public.queue_jobs_meta
  where msg_id = p_job_id;

  select organization_id into dependency_org
  from public.queue_jobs_meta
  where msg_id = p_depends_on_job_id;

  if job_org is null or dependency_org is null or job_org <> dependency_org then
    return false;
  end if;

  insert into public.queue_job_dependencies (job_id, depends_on_job_id)
  values (p_job_id, p_depends_on_job_id)
  on conflict do nothing;
  return true;
end;
$$;

revoke execute on function public.add_job_dependency(bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.add_job_dependency(bigint, bigint)
  to service_role;

-- Lease the highest-priority claimable job of the requested types. Returns
-- nothing when the queue is empty. The pgmq message is deleted here: once the
-- meta row is leased it is the durable record, and leaving the message behind
-- would let a later read deliver it again.
create function public.claim_next_job(
  p_job_types text[],
  p_lease_seconds int default 300
)
returns table (
  msg_id bigint,
  organization_id text,
  analysis_id uuid,
  job_type text,
  payload jsonb,
  idempotency_key text,
  attempts int,
  max_attempts int,
  checkpoint jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.queue_jobs_meta;
begin
  select * into claimed
  from public.queue_jobs_meta q
  where q.status = 'queued'
    and q.job_type = any (p_job_types)
    and (q.lease_expires_at is null or q.lease_expires_at < now())
    and not exists (
      select 1
      from public.queue_job_dependencies d
      join public.queue_jobs_meta dep on dep.msg_id = d.depends_on_job_id
      where d.job_id = q.msg_id
        and dep.status <> 'completed'
    )
  order by q.priority desc, q.created_at
  for update skip locked
  limit 1;

  if claimed.msg_id is null then
    return;
  end if;

  update public.queue_jobs_meta q
  set status = 'claimed',
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      heartbeat_at = now(),
      started_at = coalesce(q.started_at, now()),
      attempts = q.attempts + 1
  where q.msg_id = claimed.msg_id;

  begin
    perform pgmq.delete('queue_jobs', claimed.msg_id);
  exception when others then
    null; -- already gone; the meta row is what we claim on
  end;

  msg_id := claimed.msg_id;
  organization_id := claimed.organization_id;
  analysis_id := claimed.analysis_id;
  job_type := claimed.job_type;
  payload := claimed.payload;
  idempotency_key := claimed.idempotency_key;
  attempts := claimed.attempts + 1;
  max_attempts := claimed.max_attempts;
  checkpoint := claimed.checkpoint;
  return next;
end;
$$;

revoke execute on function public.claim_next_job(text[], int) from public, anon, authenticated;
grant execute on function public.claim_next_job(text[], int) to service_role;

-- Extend the lease of a job that is still working. Returns false when the job
-- is no longer ours (cancelled, or the lease was reclaimed).
create function public.heartbeat_job(
  p_msg_id bigint,
  p_lease_seconds int default 300
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.queue_jobs_meta q
  set heartbeat_at = now(),
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      status = case when q.status = 'claimed' then 'running' else q.status end
  where q.msg_id = p_msg_id
    and q.status in ('claimed', 'running', 'checkpointed');
  return found;
end;
$$;

revoke execute on function public.heartbeat_job(bigint, int) from public, anon, authenticated;
grant execute on function public.heartbeat_job(bigint, int) to service_role;

-- Put a job back on the queue. Delay is modelled as "not claimable until", so no
-- second pgmq message is created and duplicate deliveries cannot happen.
create function public.requeue_job(
  p_msg_id bigint,
  p_delay_seconds int default 0,
  p_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.queue_jobs_meta q
  set status = 'queued',
      lease_expires_at = case
        when p_delay_seconds > 0 then now() + make_interval(secs => p_delay_seconds)
      end,
      heartbeat_at = null,
      last_error = coalesce(p_reason, q.last_error)
  where q.msg_id = p_msg_id
    and q.status in ('claimed', 'running', 'checkpointed', 'failed');
  return found;
end;
$$;

revoke execute on function public.requeue_job(bigint, int, text) from public, anon, authenticated;
grant execute on function public.requeue_job(bigint, int, text) to service_role;

-- Ask a job to stop. The worker polls its own row between steps and exits; a
-- job that is merely queued never starts. Deliberately not a hard kill, because
-- the only thing that can kill a running Edge isolate is the isolate itself.
create function public.cancel_job(p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select status from public.queue_jobs_meta where msg_id = p_msg_id), '') = 'queued'
  then
    begin
      perform pgmq.delete('queue_jobs', p_msg_id);
    exception when others then
      null;
    end;
  end if;

  update public.queue_jobs_meta q
  set status = 'cancelled',
      lease_expires_at = null,
      heartbeat_at = null,
      completed_at = now()
  where q.msg_id = p_msg_id
    and q.status in ('queued', 'claimed', 'running', 'checkpointed');
  return found;
end;
$$;

revoke execute on function public.cancel_job(bigint) from public, anon, authenticated;
grant execute on function public.cancel_job(bigint) to service_role;

-- A claimed job counts as cancelled when its row says so. Workers call this
-- between steps rather than trusting a flag they cached at claim time.
create function public.job_is_cancelled(p_msg_id bigint)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.queue_jobs_meta q
    where q.msg_id = p_msg_id and q.status = 'cancelled'
  );
$$;

revoke execute on function public.job_is_cancelled(bigint) from public, anon, authenticated;
grant execute on function public.job_is_cancelled(bigint) to service_role;

-- Record progress inside one job so a retry resumes instead of restarting.
-- Only accepted while the worker still holds the lease.
create function public.checkpoint_job(
  p_msg_id bigint,
  p_checkpoint jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.queue_jobs_meta q
  set checkpoint = p_checkpoint,
      status = 'checkpointed',
      heartbeat_at = now(),
      lease_expires_at = now() + interval '5 minutes'
  where q.msg_id = p_msg_id
    and q.status in ('claimed', 'running', 'checkpointed');
  return found;
end;
$$;

revoke execute on function public.checkpoint_job(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.checkpoint_job(bigint, jsonb) to service_role;

create function public.complete_job(
  p_msg_id bigint,
  p_result jsonb default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.queue_jobs_meta q
  set status = 'completed',
      result = p_result,
      completed_at = now(),
      lease_expires_at = null,
      heartbeat_at = null,
      last_error = null
  where q.msg_id = p_msg_id
    and q.status in ('claimed', 'running', 'checkpointed');
  return found;
end;
$$;

revoke execute on function public.complete_job(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.complete_job(bigint, jsonb) to service_role;

-- One place decides what a failure means, so every worker retries the same way.
-- Retries back off exponentially with jitter; attempts beyond max_attempts go to
-- the dead-letter queue instead of being silently dropped.
create function public.fail_job(
  p_msg_id bigint,
  p_error text,
  p_base_delay_seconds int default 15
)
returns table (outcome text, retry_in_seconds int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.queue_jobs_meta;
  delay int;
begin
  select * into job from public.queue_jobs_meta q where q.msg_id = p_msg_id;
  if job.msg_id is null then
    outcome := 'unknown';
    retry_in_seconds := null;
    return next;
    return;
  end if;

  if job.attempts >= job.max_attempts then
    perform public.dead_letter_job(job.msg_id, p_error);
    outcome := 'dead_lettered';
    retry_in_seconds := null;
    return next;
    return;
  end if;

  -- 2^attempts × base, capped at an hour, plus up to 50% jitter so a burst of
  -- failures does not retry in lockstep.
  delay := least(
    (power(2, job.attempts) * p_base_delay_seconds)::int,
    3600
  );
  delay := delay + (random() * delay * 0.5)::int;

  update public.queue_jobs_meta q
  set status = 'queued',
      last_error = p_error,
      lease_expires_at = now() + make_interval(secs => delay),
      heartbeat_at = null
  where q.msg_id = p_msg_id;

  outcome := 'retry_scheduled';
  retry_in_seconds := delay;
  return next;
end;
$$;

revoke execute on function public.fail_job(bigint, text, int) from public, anon, authenticated;
grant execute on function public.fail_job(bigint, text, int) to service_role;

-- Move an exhausted or unrecoverable job to the dead-letter queue. Copies the
-- message into the DLQ mailbox so it is visible there too, and records why.
create function public.dead_letter_job(
  p_msg_id bigint,
  p_reason text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.queue_jobs_meta;
  dlq_msg_id bigint;
begin
  select * into job from public.queue_jobs_meta where msg_id = p_msg_id;
  if job.msg_id is null then
    return null;
  end if;

  select pgmq.send(
    'queue_jobs_dlq',
    jsonb_build_object(
      'jobId', job.msg_id,
      'organizationId', job.organization_id,
      'jobType', job.job_type,
      'idempotencyKey', job.idempotency_key,
      'reason', p_reason
    ),
    0
  ) into dlq_msg_id;

  insert into public.queue_jobs_dlq_meta (
    msg_id, original_msg_id, organization_id, job_type, idempotency_key,
    payload, failure_reason, attempts
  ) values (
    dlq_msg_id, job.msg_id, job.organization_id, job.job_type,
    job.idempotency_key || ':' || job.attempts::text, job.payload, p_reason, job.attempts
  )
  on conflict (organization_id, idempotency_key) do nothing;

  update public.queue_jobs_meta q
  set status = 'dead_letter',
      last_error = p_reason,
      completed_at = now(),
      lease_expires_at = null
  where q.msg_id = p_msg_id;

  return dlq_msg_id;
end;
$$;

revoke execute on function public.dead_letter_job(bigint, text) from public, anon, authenticated;
grant execute on function public.dead_letter_job(bigint, text) to service_role;

-- Cron entry point. Reclaims jobs whose lease expired without a heartbeat and
-- dead-letters the ones that are out of attempts. Only touches rows that are
-- actually stale, so running it often is cheap and cannot double-deliver.
create function public.recover_stale_jobs(
  p_grace_seconds int default 0,
  p_limit int default 50
)
returns table (requeued int, dead_lettered int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  stale public.queue_jobs_meta;
  r int := 0;
  d int := 0;
  delay int := 0;
begin
  for stale in
    select * from public.queue_jobs_meta q
    where q.status in ('claimed', 'running', 'checkpointed')
      and q.lease_expires_at is not null
      and q.lease_expires_at < now() - make_interval(secs => p_grace_seconds)
    order by q.lease_expires_at
    for update skip locked
    limit p_limit
  loop
    if stale.attempts >= stale.max_attempts then
      perform public.dead_letter_job(stale.msg_id, 'lease expired after ' || stale.attempts::text || ' attempts');
      d := d + 1;
    else
      delay := least(
        (power(2, stale.attempts) * 15)::int,
        3600
      );
      delay := delay + (random() * delay * 0.5)::int;
      update public.queue_jobs_meta q
      set status = 'queued',
          lease_expires_at = now() + make_interval(secs => delay),
          heartbeat_at = null,
          last_error = coalesce(q.last_error, 'lease expired')
      where q.msg_id = stale.msg_id;
      r := r + 1;
    end if;
  end loop;

  requeued := r;
  dead_lettered := d;
  return next;
end;
$$;

revoke execute on function public.recover_stale_jobs(int, int) from public, anon, authenticated;
grant execute on function public.recover_stale_jobs(int, int) to service_role;
