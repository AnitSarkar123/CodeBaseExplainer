-- Remember the tutor's last answer per (analysis, learner): a session timeout
-- or a sign-out must not lose what was generated. Additive and reversible.

alter table public.tutor_progress add column if not exists last_result jsonb;
