-- ============================================================================
-- NOVA OS — Phase 10: the connected pipeline
--
-- Every stage already existed and each one kept its own gates. What was missing
-- was the thread between them: a draft waited for a tap, an interested reply had
-- no offer in it, and an accepted quote waited for the owner to open checkout.
--
-- This file adds exactly three things:
--   * `business_settings.auto_send_outreach` — the owner's switch that lets the
--     loop approve the outreach it wrote. It does not weaken a gate: a send
--     still needs email on, a mode at outreach or higher, a verified sender, no
--     suppression, and room under the daily cap.
--   * `nova_pipeline_snapshot` — a read-only view of the two pieces of work the
--     Phase 8 snapshot does not count: drafts the loop may send, and accepted
--     quotes that have no payment link yet.
--   * a `business_health` refresh so the app can see the new switch (and the
--     live-mode flag the Providers screen already reads but was never sent).
--
-- Nothing here charges money, sends mail or invents an amount. The handlers that
-- act on these rows keep the Phase 2–7 gates unchanged.
-- ============================================================================

alter table public.business_settings
  add column if not exists auto_send_outreach boolean not null default false;

comment on column public.business_settings.auto_send_outreach is
  'When true, the company loop approves the drafts it wrote and queues them for send. Every send gate still applies.';

-- ---------------------------------------------------------------------------
-- nova_pipeline_snapshot — what the loop needs beyond the Phase 8 snapshot.
--
-- SECURITY DEFINER, but every query filters owner_id. The scheduler calls it
-- with the service role; an app session may only ask for its own owner.
-- ---------------------------------------------------------------------------
create or replace function public.nova_pipeline_snapshot(p_owner_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(p_owner_id, auth.uid());
  v_settings public.business_settings;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  if not public.is_service_request() and v_owner <> auth.uid() then
    raise exception 'not allowed to read another owner company';
  end if;

  select * into v_settings
  from public.business_settings
  where owner_id = v_owner;

  if v_settings.owner_id is null then
    raise exception 'no business settings exist for this owner yet';
  end if;

  return jsonb_build_object(
    'autoSend', coalesce(v_settings.auto_send_outreach, false),
    'emailEnabled', v_settings.email_enabled,
    'paymentsLive', coalesce(v_settings.payments_live, false),
    'mode', v_settings.autonomy_mode,
    'drafts', (
      select count(*)::int
      from public.outreach_messages m
      where m.owner_id = v_owner
        and m.status = 'draft'
    ),
    'nextDraftId', (
      select m.id
      from public.outreach_messages m
      where m.owner_id = v_owner
        and m.status = 'draft'
      order by m.created_at asc
      limit 1
    ),
    -- A quote the customer accepted, with no payment link emailed yet. The
    -- marker is the sent email itself, so a failed send is retried instead of
    -- being treated as done because a payment row happens to exist.
    'checkoutQuotes', (
      select count(*)::int
      from public.quotes q
      where q.owner_id = v_owner
        and q.status = 'accepted'
        and q.accepted_at is not null
        and (q.expires_at is null or q.expires_at > now())
        and not exists (
          select 1 from public.outreach_messages m
          where m.owner_id = q.owner_id
            and m.idempotency_key = 'checkout:' || q.id::text
            and m.status = 'sent'
        )
    ),
    'nextCheckoutQuoteId', (
      select q.id
      from public.quotes q
      where q.owner_id = v_owner
        and q.status = 'accepted'
        and q.accepted_at is not null
        and (q.expires_at is null or q.expires_at > now())
        and not exists (
          select 1 from public.outreach_messages m
          where m.owner_id = q.owner_id
            and m.idempotency_key = 'checkout:' || q.id::text
            and m.status = 'sent'
        )
      order by q.accepted_at asc
      limit 1
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- business_health — unchanged, plus the two settings columns the screens read.
-- ---------------------------------------------------------------------------
create or replace function public.business_health()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_queue jsonb;
  v_worker jsonb;
  v_settings jsonb;
  v_counts jsonb;
begin
  if v_owner is null then
    return jsonb_build_object('ok', false, 'error', 'sign in required');
  end if;

  select jsonb_build_object(
           'queued', count(*) filter (where status = 'queued'),
           'running', count(*) filter (where status = 'running'),
           'failed', count(*) filter (where status = 'failed'),
           'dead', count(*) filter (where status = 'dead'),
           'succeeded24h', count(*) filter (
             where status = 'succeeded' and finished_at > now() - interval '24 hours'
           )
         )
  into v_queue
  from public.agent_jobs
  where owner_id = v_owner;

  select to_jsonb(h)
  into v_worker
  from (
    select worker_id,
           status,
           version,
           last_seen_at,
           (now() - last_seen_at) < interval '2 minutes' as alive
    from public.worker_heartbeats
    where owner_id = v_owner
    order by last_seen_at desc
    limit 1
  ) h;

  select to_jsonb(s)
  into v_settings
  from (
    select autonomy_mode,
           company_name,
           daily_lead_cap,
           daily_email_cap,
           max_concurrency,
           score_threshold,
           ai_budget_cents,
           ai_spend_cents,
           email_enabled,
           discovery_enabled,
           production_enabled,
           payments_live,
           stripe_live_mode,
           auto_send_outreach,
           updated_at
    from public.business_settings
    where owner_id = v_owner
  ) s;

  select jsonb_build_object(
           'leads', (select count(*) from public.leads where owner_id = v_owner),
           'deals', (select count(*) from public.deals where owner_id = v_owner),
           'memories', (select count(*) from public.company_memory where owner_id = v_owner),
           'events24h', (
             select count(*) from public.agent_events
             where owner_id = v_owner and created_at > now() - interval '24 hours'
           )
         )
  into v_counts;

  return jsonb_build_object(
    'ok', true,
    'owner_id', v_owner,
    'phase', 'phase1',
    'queue', coalesce(v_queue, '{}'::jsonb),
    'worker', v_worker,
    'settings', v_settings,
    'counts', coalesce(v_counts, '{}'::jsonb),
    'checked_at', now()
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------------
revoke all on function public.nova_pipeline_snapshot(uuid) from public, anon;
grant execute on function public.nova_pipeline_snapshot(uuid) to authenticated, service_role;

revoke all on function public.business_health() from public, anon;
grant execute on function public.business_health() to authenticated, service_role;
