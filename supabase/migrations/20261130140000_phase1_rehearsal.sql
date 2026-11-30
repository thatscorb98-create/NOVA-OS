-- ============================================================================
-- NOVA OS — Autonomy phase 1: end-to-end rehearsal harness
--
-- Phase 9 built `audit_runs` as a dry-run-only report. A rehearsal is the
-- opposite: it deliberately exercises real machinery — a real draft, a real
-- send to the owner's own seed inboxes, a real reply, a real Stripe *test*
-- checkout. So the row that records it must not pretend to be a dry run.
--
--   * `kind` separates the two: `dry_run` (phase 9) and `rehearsal` (phase 1).
--   * `dry_run = (kind = 'dry_run')` keeps the old guarantee exactly: a dry-run
--     row can never claim to have run, and a rehearsal row can never hide
--     behind the dry-run flag that the audit UI relies on.
--   * `stage` is the cursor the runner advances; `next_action` is the sentence
--     shown in the app for the step only the owner can do.
--   * `waiting` is a first-class status: it means "nothing is broken, a human
--     step is outstanding", and it is never reported as a pass.
--
-- Every seed row the harness creates is `is_test = true`, so phase 0's metrics
-- keep excluding rehearsals from live numbers.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. audit_runs gains a kind, a stage cursor and a waiting status.
-- ---------------------------------------------------------------------------

alter table public.audit_runs
  add column if not exists kind text not null default 'dry_run';

alter table public.audit_runs
  add column if not exists stage text;

alter table public.audit_runs
  add column if not exists stage_job_id uuid references public.agent_jobs (id) on delete set null;

alter table public.audit_runs
  add column if not exists next_action text;

alter table public.audit_runs
  add column if not exists lead_domain text;

alter table public.audit_runs
  add column if not exists seed_gmail text;

alter table public.audit_runs
  add column if not exists seed_outlook text;

alter table public.audit_runs drop constraint if exists audit_runs_kind_check;
alter table public.audit_runs add constraint audit_runs_kind_check
  check (kind in ('dry_run', 'rehearsal'));

alter table public.audit_runs drop constraint if exists audit_runs_status_check;
alter table public.audit_runs add constraint audit_runs_status_check
  check (status in ('queued', 'running', 'waiting', 'passed', 'failed', 'blocked'));

-- Replace the phase 9 dry-run-only constraint with the kind-aware one. Rows
-- written before this migration all have kind = 'dry_run' and dry_run = true,
-- so they satisfy it unchanged.
alter table public.audit_runs drop constraint if exists audit_runs_dry_run_check;
alter table public.audit_runs add constraint audit_runs_dry_run_check
  check (dry_run = (kind = 'dry_run'));

create index if not exists audit_runs_owner_kind_idx
  on public.audit_runs (owner_id, kind, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. start_rehearsal_run — the owner starts one rehearsal.
--
-- The two seed leads are created here, not by a model, and they are marked
-- `is_test`. The domain is the owner-controlled domain used for research, so
-- `atlas.research` fetches a real page the owner owns.
-- ---------------------------------------------------------------------------

create or replace function public.start_rehearsal_run(
  p_lead_domain text,
  p_seed_gmail text,
  p_seed_outlook text
)
returns public.audit_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_settings public.business_settings;
  v_domain text := lower(btrim(coalesce(p_lead_domain, '')));
  v_gmail text := lower(btrim(coalesce(p_seed_gmail, '')));
  v_outlook text := lower(btrim(coalesce(p_seed_outlook, '')));
  v_run public.audit_runs;
  v_job public.agent_jobs;
  v_lead_gmail uuid;
  v_lead_outlook uuid;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  select * into v_settings
  from public.business_settings
  where owner_id = v_owner;

  if v_settings.owner_id is null then
    raise exception 'no business settings exist for this owner';
  end if;

  -- A rehearsal sends real email. Without a postal address and sender name the
  -- phase 0 gate would refuse it, so refuse it here with a clearer message
  -- instead of starting a run that cannot pass.
  if coalesce(btrim(v_settings.sender_name), '') = ''
     or coalesce(btrim(v_settings.postal_address), '') = '' then
    raise exception 'set the compliance footer (sender name and postal address) before rehearsing';
  end if;

  if v_domain = '' or v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then
    raise exception 'a rehearsal needs the owner-controlled domain, like example.com';
  end if;

  if position('@' in v_gmail) < 2 or position('.' in v_gmail) < 2
     or v_gmail ~ '\s' then
    raise exception 'the Gmail seed address is not a valid email address';
  end if;

  if position('@' in v_outlook) < 2 or position('.' in v_outlook) < 2
     or v_outlook ~ '\s' then
    raise exception 'the Outlook seed address is not a valid email address';
  end if;

  if v_gmail = v_outlook then
    raise exception 'the two seed inboxes must be different addresses';
  end if;

  if exists (
    select 1 from public.audit_runs
    where owner_id = v_owner
      and kind = 'rehearsal'
      and status in ('queued', 'running', 'waiting')
  ) then
    raise exception 'a rehearsal is already in progress';
  end if;

  -- Seed leads. is_test keeps every phase 0 metric honest. A second rehearsal
  -- reuses the seeds it created before instead of piling up duplicate leads.
  select c.lead_id into v_lead_gmail
  from public.contacts c
  join public.leads l on l.id = c.lead_id
  where c.owner_id = v_owner
    and c.email_normalized = v_gmail
    and l.is_test = true
  limit 1;

  if v_lead_gmail is null then
    insert into public.leads (
      owner_id, business_name, website, domain, industry, location,
      source_kind, source_url, status, is_test, notes
    )
    values (
      v_owner, 'Rehearsal seed — Gmail', 'https://' || v_domain, v_domain,
      'Digital services', 'Austin, TX', 'manual', 'https://' || v_domain,
      'discovered', true, 'Phase 1 rehearsal seed. Not a real prospect.'
    )
    returning id into v_lead_gmail;
  else
    update public.leads
    set website = 'https://' || v_domain,
        domain = v_domain,
        updated_at = now()
    where id = v_lead_gmail;
  end if;

  select c.lead_id into v_lead_outlook
  from public.contacts c
  join public.leads l on l.id = c.lead_id
  where c.owner_id = v_owner
    and c.email_normalized = v_outlook
    and l.is_test = true
  limit 1;

  if v_lead_outlook is null then
    insert into public.leads (
      owner_id, business_name, website, domain, industry, location,
      source_kind, source_url, status, is_test, notes
    )
    values (
      v_owner, 'Rehearsal seed — Outlook', 'https://' || v_domain, v_domain,
      'Digital services', 'Austin, TX', 'manual', 'https://' || v_domain,
      'discovered', true, 'Phase 1 rehearsal seed. Not a real prospect.'
    )
    returning id into v_lead_outlook;
  else
    update public.leads
    set website = 'https://' || v_domain,
        domain = v_domain,
        updated_at = now()
    where id = v_lead_outlook;
  end if;

  insert into public.contacts (owner_id, lead_id, name, email, email_normalized, verified)
  select v_owner, lead.id, lead.name, lead.email, lead.email, true
  from (values
    (v_lead_gmail, 'Rehearsal seed (Gmail)', v_gmail),
    (v_lead_outlook, 'Rehearsal seed (Outlook)', v_outlook)
  ) as lead(id, name, email)
  where not exists (
    select 1 from public.contacts existing
    where existing.owner_id = v_owner
      and existing.email_normalized = lead.email
  );

  insert into public.audit_runs (
    owner_id, status, dry_run, kind, stage, next_action, checks,
    lead_domain, seed_gmail, seed_outlook
  )
  values (
    v_owner, 'queued', false, 'rehearsal', 'lead', 'starting the rehearsal',
    jsonb_build_array(
      jsonb_build_object(
        'key', 'seed_leads',
        'status', 'pass',
        'detail', 'Two is_test seed leads were created for the owner-controlled domain.',
        'data', jsonb_build_object(
          'domain', v_domain,
          'leads', jsonb_build_array(v_lead_gmail, v_lead_outlook),
          'seeds', jsonb_build_array(v_gmail, v_outlook)
        ),
        'at', now()
      )
    ),
    v_domain, v_gmail, v_outlook
  )
  returning * into v_run;

  select * into v_job
  from public.enqueue_agent_job(
    'rehearsal.run',
    jsonb_build_object('auditRunId', v_run.id, 'stage', 'lead'),
    'rehearsal:' || v_run.id::text || ':lead',
    now(),
    40,
    v_owner
  );

  update public.audit_runs
  set job_id = v_job.id, stage_job_id = v_job.id, updated_at = now()
  where id = v_run.id
  returning * into v_run;

  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. record_rehearsal_stage — worker only.
--
-- One entry per stage key; a retried step replaces its own result. The cursor
-- (`stage`) and the owner-facing sentence (`next_action`) are set from the
-- arguments so the app can show exactly what is outstanding.
-- ---------------------------------------------------------------------------

create or replace function public.record_rehearsal_stage(
  p_run_id uuid,
  p_stage text,
  p_status text,
  p_detail text default null,
  p_data jsonb default '{}'::jsonb,
  p_next_stage text default null,
  p_next_action text default null
)
returns public.audit_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.audit_runs;
  v_key text := left(btrim(coalesce(p_stage, '')), 80);
  v_checks jsonb;
  v_status text;
begin
  if not public.is_service_request() then
    raise exception 'rehearsal stages are recorded by the worker only';
  end if;

  if p_status not in ('pass', 'fail', 'blocked', 'waiting') then
    raise exception 'unknown rehearsal stage status "%"', p_status;
  end if;

  if v_key = '' then
    raise exception 'a rehearsal stage needs a name';
  end if;

  select * into v_run from public.audit_runs where id = p_run_id for update;
  if v_run.id is null then
    raise exception 'that rehearsal does not exist';
  end if;
  if v_run.kind <> 'rehearsal' then
    raise exception 'that run is not a rehearsal';
  end if;
  if v_run.status not in ('queued', 'running', 'waiting') then
    raise exception 'the rehearsal is already finished';
  end if;

  select coalesce(jsonb_agg(entry), '[]'::jsonb)
  into v_checks
  from jsonb_array_elements(v_run.checks) entry
  where entry ->> 'key' is distinct from v_key
    and entry ->> 'key' not like 'placement:%';

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', v_key,
      'status', p_status,
      'detail', left(coalesce(nullif(btrim(p_detail), ''), ''), 600),
      'data', coalesce(p_data, '{}'::jsonb),
      'at', now()
    )
  );

  -- Placement entries are owned by the owner action, not by the stage record,
  -- so carry them across a stage rewrite.
  v_checks := v_checks || coalesce((
    select jsonb_agg(entry)
    from jsonb_array_elements(v_run.checks) entry
    where entry ->> 'key' like 'placement:%'
  ), '[]'::jsonb);

  v_status := case when p_status = 'waiting' then 'waiting' else 'running' end;

  update public.audit_runs
  set checks = v_checks,
      status = v_status,
      stage = coalesce(nullif(btrim(p_next_stage), ''), p_stage),
      next_action = nullif(btrim(coalesce(p_next_action, '')), ''),
      stage_job_id = job_id,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = p_run_id
  returning * into v_run;

  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. record_rehearsal_placement — owner only.
--
-- Inbox placement cannot be observed by the backend without opening the seed
-- mailbox, so the owner reports it. `missing` is a failure, never a pass.
-- ---------------------------------------------------------------------------

create or replace function public.record_rehearsal_placement(
  p_run_id uuid,
  p_provider text,
  p_placement text
)
returns public.audit_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_run public.audit_runs;
  v_provider text := lower(btrim(coalesce(p_provider, '')));
  v_placement text := lower(btrim(coalesce(p_placement, '')));
  v_key text;
  v_checks jsonb;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  if v_provider not in ('gmail', 'outlook') then
    raise exception 'placement is recorded for the gmail or outlook seed only';
  end if;

  if v_placement not in ('inbox', 'spam', 'missing') then
    raise exception 'placement must be inbox, spam or missing';
  end if;

  select * into v_run
  from public.audit_runs
  where id = p_run_id and owner_id = v_owner
  for update;

  if v_run.id is null then
    raise exception 'that rehearsal does not exist for this owner';
  end if;
  if v_run.kind <> 'rehearsal' then
    raise exception 'that run is not a rehearsal';
  end if;
  if v_run.status not in ('queued', 'running', 'waiting') then
    raise exception 'the rehearsal is already finished';
  end if;

  -- The owner only reports placement for something that was actually sent.
  if not exists (
    select 1 from jsonb_array_elements(v_run.checks) entry
    where entry ->> 'key' = 'send' and entry ->> 'status' = 'pass'
  ) then
    raise exception 'nothing has been sent yet, so there is no placement to record';
  end if;

  v_key := 'placement:' || v_provider;

  select coalesce(jsonb_agg(entry), '[]'::jsonb)
  into v_checks
  from jsonb_array_elements(v_run.checks) entry
  where entry ->> 'key' is distinct from v_key;

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object(
      'key', v_key,
      'status', case when v_placement = 'missing' then 'fail' else 'pass' end,
      'detail', case v_placement
        when 'inbox' then 'The owner found the message in the inbox.'
        when 'spam' then 'The owner found the message in the spam folder.'
        else 'The owner could not find the message at all.'
      end,
      'data', jsonb_build_object('provider', v_provider, 'placement', v_placement),
      'at', now()
    )
  );

  update public.audit_runs
  set checks = v_checks,
      status = 'running',
      next_action = 'placement recorded; continue the rehearsal',
      updated_at = now()
  where id = p_run_id
  returning * into v_run;

  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. resume_rehearsal_run — the owner continues after a human step.
-- ---------------------------------------------------------------------------

create or replace function public.resume_rehearsal_run(p_run_id uuid)
returns public.audit_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_run public.audit_runs;
  v_job public.agent_jobs;
  v_stage text;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  select * into v_run
  from public.audit_runs
  where id = p_run_id and owner_id = v_owner
  for update;

  if v_run.id is null then
    raise exception 'that rehearsal does not exist for this owner';
  end if;
  if v_run.kind <> 'rehearsal' then
    raise exception 'that run is not a rehearsal';
  end if;
  if v_run.status in ('passed', 'failed', 'blocked') then
    raise exception 'that rehearsal is already finished';
  end if;

  v_stage := coalesce(nullif(v_run.stage, ''), 'lead');

  select * into v_job
  from public.enqueue_agent_job(
    'rehearsal.run',
    jsonb_build_object('auditRunId', v_run.id, 'stage', v_stage, 'resume', true),
    'rehearsal:' || v_run.id::text || ':' || v_stage || ':' ||
      (extract(epoch from now())::bigint % 100000)::text,
    now(),
    40,
    v_owner
  );

  update public.audit_runs
  set status = 'running',
      stage_job_id = v_job.id,
      next_action = 'resumed',
      updated_at = now()
  where id = v_run.id
  returning * into v_run;

  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. finish_audit_run — now derives `waiting` as well.
--
-- A rehearsal that stopped on a human step must not report passed, and a run
-- with one failure is still failed even if a waiting step is outstanding.
-- ---------------------------------------------------------------------------

create or replace function public.finish_audit_run(
  p_run_id uuid,
  p_summary jsonb default '{}'::jsonb
)
returns public.audit_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.audit_runs;
  v_passed integer;
  v_failed integer;
  v_blocked integer;
  v_waiting integer;
  v_status text;
begin
  if not public.is_service_request() then
    raise exception 'audit runs are finished by the worker only';
  end if;

  select * into v_run from public.audit_runs where id = p_run_id for update;
  if v_run.id is null then
    raise exception 'that audit run does not exist';
  end if;
  if v_run.status not in ('queued', 'running', 'waiting') then
    return v_run;
  end if;

  select
    count(*) filter (where entry ->> 'status' = 'pass')::int,
    count(*) filter (where entry ->> 'status' = 'fail')::int,
    count(*) filter (where entry ->> 'status' = 'blocked')::int,
    count(*) filter (where entry ->> 'status' = 'waiting')::int
  into v_passed, v_failed, v_blocked, v_waiting
  from jsonb_array_elements(v_run.checks) entry;

  v_status := case
    when v_failed > 0 then 'failed'
    when v_blocked > 0 then 'blocked'
    when v_waiting > 0 then 'waiting'
    else 'passed'
  end;

  update public.audit_runs
  set status = v_status,
      finished_at = case when v_status = 'waiting' then null else now() end,
      updated_at = now(),
      summary = coalesce(p_summary, '{}'::jsonb) || jsonb_build_object(
        'checks', jsonb_array_length(v_run.checks),
        'passed', v_passed,
        'failed', v_failed,
        'blocked', v_blocked,
        'waiting', v_waiting
      )
  where id = p_run_id
  returning * into v_run;

  insert into public.agent_events (owner_id, job_id, kind, level, message, data)
  values (
    v_run.owner_id,
    v_run.job_id,
    case when v_run.kind = 'rehearsal' then 'rehearsal.run' else 'audit.run' end,
    case when v_status = 'failed' then 'warn' else 'info' end,
    case
      when v_run.kind = 'rehearsal' then case v_status
        when 'passed' then 'Rehearsal passed every stage.'
        when 'waiting' then 'Rehearsal stopped on a step only the owner can do.'
        when 'blocked' then 'Rehearsal finished with blocked stages; see the report.'
        else 'Rehearsal found failures; see the report.'
      end
      else case v_status
        when 'passed' then 'Dry-run audit passed every check.'
        when 'blocked' then 'Dry-run audit finished with blocked checks; see the report.'
        else 'Dry-run audit found failures; see the report.'
      end
    end,
    jsonb_build_object('auditRunId', v_run.id, 'kind', v_run.kind, 'status', v_status,
                       'passed', v_passed, 'failed', v_failed, 'blocked', v_blocked,
                       'waiting', v_waiting)
  );

  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Execute privileges
-- ---------------------------------------------------------------------------

revoke all on function public.start_rehearsal_run(text, text, text) from public, anon;
grant execute on function public.start_rehearsal_run(text, text, text) to authenticated, service_role;

revoke all on function public.resume_rehearsal_run(uuid) from public, anon;
grant execute on function public.resume_rehearsal_run(uuid) to authenticated, service_role;

revoke all on function public.record_rehearsal_placement(uuid, text, text) from public, anon;
grant execute on function public.record_rehearsal_placement(uuid, text, text) to authenticated, service_role;

revoke all on function public.record_rehearsal_stage(uuid, text, text, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.record_rehearsal_stage(uuid, text, text, text, jsonb, text, text)
  to service_role;
