-- The select policy on queue_jobs_meta existed, but the table's privileges were
-- revoked from authenticated and only service_role got them back, so a member's
-- read was refused before the policy was even consulted — the docs reader's
-- progress query (queue job stages) failed with "permission denied".

grant select on public.queue_jobs_meta to authenticated;
