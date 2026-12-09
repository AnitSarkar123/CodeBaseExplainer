-- Scheduled maintenance on pg_cron.
--
-- Every job here is idempotent and cheap when there is nothing to do, so running
-- one more time than necessary costs nothing. The consumer is deliberately NOT
-- scheduled from SQL: pg_net calls need the service-role key, and putting that
-- in the database just to start a worker is a worse trade than a Vercel cron
-- route that already holds the key in its environment. See docs/DEPLOYMENT.md.

create extension if not exists pg_cron;

-- cron.schedule raises on a duplicate job name and there is no "upsert" form.
-- Replacing by name is the only way to keep this migration re-runnable.
create or replace function public.schedule_cron_job(
  p_name text,
  p_schedule text,
  p_command text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from cron.job where jobname = p_name) then
    perform cron.unschedule(p_name);
  end if;

  perform cron.schedule(p_name, p_schedule, p_command);
end;
$$;

revoke execute on function public.schedule_cron_job(text, text, text) from public, anon, authenticated;

-- Reclaim jobs whose worker died without a heartbeat. Two minutes of grace
-- covers a slow claim→heartbeat gap without leaving a dead job stuck.
select public.schedule_cron_job(
  'cartograph-recover-stale-jobs',
  '* * * * *',
  'select public.recover_stale_jobs(120, 50)'
);

-- Model answers are reused for as long as they are cheap to store. 90 days is
-- longer than any provider's prompt version lives, so nothing stale survives.
select public.schedule_cron_job(
  'cartograph-cleanup-ai-cache',
  '17 3 * * *',
  $cron$delete from public.ai_cache where created_at < now() - interval '90 days'$cron$
);

-- Job history is a debugging aid, not an audit log. Seven days is enough to
-- answer "what happened last night" without letting the table grow forever.
select public.schedule_cron_job(
  'cartograph-cleanup-finished-jobs',
  '27 3 * * *',
  $cron$delete from public.queue_jobs_meta
          where status in ('completed', 'cancelled', 'dead_letter')
            and coalesce(completed_at, created_at) < now() - interval '7 days'$cron$
);

-- Dead letters are kept longer than finished jobs because they are the only
-- record of a failure that was never resolved.
select public.schedule_cron_job(
  'cartograph-cleanup-dead-letters',
  '37 3 * * *',
  $cron$delete from public.queue_jobs_dlq_meta where failed_at < now() - interval '30 days'$cron$
);

-- Archived pgmq messages are kept by pgmq itself until deleted; the mailbox is
-- only a crash-safety net here, so anything older than a week is dead weight.
select public.schedule_cron_job(
  'cartograph-cleanup-pgmq-archive',
  '47 3 * * *',
  $cron$delete from pgmq.a_queue_jobs where archived_at < now() - interval '7 days'$cron$
);
