-- Daily AI token budget, enforced in the database.
--
-- The quota belongs to the provider account, not to a tenant, so this table has
-- no organization_id. A large daily quota is not unlimited concurrency: this
-- gate exists to stop a runaway retry loop from spending the whole day's budget
-- before anyone notices, and it must be safe under concurrent workers.
--
-- Both RPCs are single statements. A read-then-write would let two workers see
-- the same remaining budget and both spend it.

create table public.ai_token_usage (
  provider text not null,
  day date not null default current_date,
  tokens int not null default 0 check (tokens >= 0),
  updated_at timestamptz not null default now(),
  primary key (provider, day)
);

alter table public.ai_token_usage enable row level security;

-- Highly privileged operational data. Members get no access at all; the admin
-- UI reads it through server code using the service role key.
revoke all on public.ai_token_usage from anon, authenticated;
grant select, insert, update on public.ai_token_usage to service_role;

-- Unconditional counter, used to record what a completed call actually spent.
create function public.record_token_usage(
  p_provider text,
  p_tokens int
)
returns int
language sql
security definer
set search_path = ''
as $$
  insert into public.ai_token_usage as t (provider, day, tokens)
  values (p_provider, current_date, greatest(p_tokens, 0))
  on conflict (provider, day) do update
    set tokens = t.tokens + greatest(p_tokens, 0),
        updated_at = now()
  returning t.tokens;
$$;

revoke execute on function public.record_token_usage(text, int) from public, anon, authenticated;
grant execute on function public.record_token_usage(text, int) to service_role;

-- Reserve budget before a call. Returns the usage total after reservation, or
-- null when the reservation would exceed the limit, in which case nothing was
-- written. `where` on the conflict branch is what makes it atomic: a row that
-- would blow the budget is not updated and the insert/update returns no rows.
create function public.consume_token_budget(
  p_provider text,
  p_tokens int,
  p_daily_limit int
)
returns int
language sql
security definer
set search_path = ''
as $$
  insert into public.ai_token_usage as t (provider, day, tokens)
  values (p_provider, current_date, greatest(p_tokens, 0))
  on conflict (provider, day) do update
    set tokens = t.tokens + greatest(p_tokens, 0),
        updated_at = now()
    where t.tokens + greatest(p_tokens, 0) <= p_daily_limit
  returning t.tokens;
$$;

revoke execute on function public.consume_token_budget(text, int, int) from public, anon, authenticated;
grant execute on function public.consume_token_budget(text, int, int) to service_role;
