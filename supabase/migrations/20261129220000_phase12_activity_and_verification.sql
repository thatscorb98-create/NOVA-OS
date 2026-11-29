-- ---------------------------------------------------------------------------
-- Phase 12 — Agent activity and lead verification
--
-- 1. Every discovered lead records which discovery job found it, so the
--    activity screen can show exactly what that action returned.
-- 2. Verification results live on the lead: whether a page was actually a
--    business page, what the check observed, and why it was rejected. `null`
--    verified means the page could not be read — not a pass.
-- ---------------------------------------------------------------------------

alter table public.leads
  add column if not exists discovered_by_job_id uuid
    references public.agent_jobs (id) on delete set null,
  add column if not exists verified boolean,
  add column if not exists verification jsonb,
  add column if not exists verification_reason text;

comment on column public.leads.discovered_by_job_id is
  'The atlas.discover job that returned this business, so the activity feed can list what one search found.';
comment on column public.leads.verified is
  'SENTINEL lead check: true = a real business page, false = rejected, null = not checkable (the site could not be read).';

create index if not exists leads_discovered_job_idx
  on public.leads (owner_id, discovered_by_job_id);
