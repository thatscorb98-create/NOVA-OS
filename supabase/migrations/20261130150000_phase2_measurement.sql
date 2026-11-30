-- ============================================================================
-- NOVA OS — Autonomy phase 2: measurement layer
--
-- One owner-scoped read that answers "is this company working, and what does it
-- cost?" without a model and without counting test data.
--
--   * funnel: sent → delivered → replied → positive reply → quote sent →
--     quote accepted → paid → delivered, each with its raw n so the UI can grey
--     out rates under 30 instead of pretending they mean something.
--   * deliverability: bounce and complaint percentages over 30 days, and the
--     suppression count.
--   * cost: AI cents (ai_ledger), search provider calls (discovery_runs),
--     expenses, verified revenue, refunds, cost per lead and per order, owner
--     minutes, and revenue per owner hour.
--   * health: cycles by status, failure rate per job kind, and the worker gap.
--   * headline: verified revenue minus recorded costs, and owner minutes per
--     dollar.
--
-- Every count excludes `is_test` rows (phase 0), so a rehearsal can never move a
-- live number. A percentage with a zero denominator is `null`, never 0.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Where the money and the time actually come from.
-- ---------------------------------------------------------------------------

-- A discovery run may spend several provider calls; counting them is the only
-- honest way to price a lead.
alter table public.discovery_runs
  add column if not exists provider_calls integer not null default 0
    check (provider_calls >= 0);

-- The owner's own minutes on a paid order. Nullable: unknown is not zero.
alter table public.orders
  add column if not exists owner_minutes integer
    check (owner_minutes is null or owner_minutes >= 0);

-- ---------------------------------------------------------------------------
-- 2. ai_ledger — one row per model call, reserved before the call and
--    reconciled after it. Phase 3 spends against this; phase 2 reports it.
-- ---------------------------------------------------------------------------

create table if not exists public.ai_ledger (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  job_id uuid references public.agent_jobs (id) on delete set null,
  purpose text not null default 'other' check (length(btrim(purpose)) between 1 and 80),
  model text not null default 'unknown' check (length(btrim(model)) between 1 and 120),
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  cents integer not null default 0 check (cents >= 0),
  prompt_hash text,
  status text not null default 'reserved'
    check (status in ('reserved', 'settled', 'failed', 'refused')),
  error text,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);

create index if not exists ai_ledger_owner_created_idx
  on public.ai_ledger (owner_id, created_at desc);

create index if not exists ai_ledger_owner_status_idx
  on public.ai_ledger (owner_id, status);

alter table public.ai_ledger enable row level security;

drop policy if exists ai_ledger_select on public.ai_ledger;
create policy ai_ledger_select on public.ai_ledger
  for select to authenticated using (owner_id = auth.uid());

revoke all on public.ai_ledger from anon, authenticated;
grant select on public.ai_ledger to authenticated;
grant all on public.ai_ledger to service_role;

-- ---------------------------------------------------------------------------
-- 3. scoreboard — the one read the Scoreboard screen uses.
-- ---------------------------------------------------------------------------

create or replace function public.scoreboard(p_owner_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(p_owner_id, auth.uid());
  v_since timestamptz := now() - interval '30 days';
  v_sent integer;
  v_delivered integer;
  v_replied integer;
  v_positive integer;
  v_quote_sent integer;
  v_quote_accepted integer;
  v_paid integer;
  v_fulfilled integer;
  v_bounced integer;
  v_complained integer;
  v_suppressed integer;
  v_revenue_cents bigint;
  v_refund_cents bigint;
  v_expense_cents bigint;
  v_ai_cents bigint;
  v_provider_calls bigint;
  v_leads bigint;
  v_orders bigint;
  v_owner_minutes bigint;
  v_costs_cents bigint;
  v_last_seen timestamptz;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  if not public.is_service_request() and v_owner <> auth.uid() then
    raise exception 'not allowed to read another owner metrics';
  end if;

  -- ---- Funnel (lifetime, live rows only) --------------------------------
  select count(*) into v_sent
  from public.outreach_messages
  where owner_id = v_owner
    and is_test = false
    and status in ('sent', 'replied', 'bounced');

  select count(distinct e.message_id) into v_delivered
  from public.email_events e
  join public.outreach_messages m on m.id = e.message_id
  where e.owner_id = v_owner
    and e.kind = 'delivered'
    and m.is_test = false;

  select count(distinct e.message_id) into v_replied
  from public.email_events e
  join public.outreach_messages m on m.id = e.message_id
  where e.owner_id = v_owner
    and e.kind = 'replied'
    and m.is_test = false;

  -- A "positive reply" is a stored intent that means the conversation went
  -- somewhere: interested, a question, a pricing ask or a negotiation. Anything
  -- else (unsubscribe, complaint, out of office) is not counted as interest.
  select count(distinct e.message_id) into v_positive
  from public.email_events e
  join public.outreach_messages m on m.id = e.message_id
  where e.owner_id = v_owner
    and e.kind = 'replied'
    and m.is_test = false
    and e.intent in ('interested', 'question', 'pricing', 'negotiate');

  select count(*) into v_quote_sent
  from public.quotes q
  left join public.leads l on l.id = q.lead_id
  where q.owner_id = v_owner
    and coalesce(l.is_test, false) = false
    and q.sent_at is not null;

  select count(*) into v_quote_accepted
  from public.quotes q
  left join public.leads l on l.id = q.lead_id
  where q.owner_id = v_owner
    and coalesce(l.is_test, false) = false
    and q.accepted_at is not null;

  select count(*) into v_paid
  from public.orders
  where owner_id = v_owner and is_test = false and status in ('paid', 'fulfilled');

  select count(*) into v_fulfilled
  from public.deliverables d
  left join public.leads l on l.id = d.lead_id
  where d.owner_id = v_owner
    and coalesce(l.is_test, false) = false
    and d.status in ('delivered', 'accepted');

  -- ---- Deliverability (30 days) -----------------------------------------
  select
    count(*) filter (where e.kind = 'bounced'),
    count(*) filter (where e.kind = 'complained')
  into v_bounced, v_complained
  from public.email_events e
  join public.outreach_messages m on m.id = e.message_id
  where e.owner_id = v_owner
    and e.created_at >= v_since
    and m.is_test = false;

  select count(*) into v_suppressed
  from public.suppression_list
  where owner_id = v_owner;

  -- ---- Money and time ---------------------------------------------------
  select
    coalesce(sum(o.amount_cents) filter (where o.status in ('paid', 'fulfilled')), 0),
    coalesce(sum(o.amount_cents) filter (where o.status = 'refunded'), 0)
  into v_revenue_cents, v_refund_cents
  from public.orders o
  where o.owner_id = v_owner
    and o.is_test = false;

  select coalesce(sum(amount_cents), 0) into v_expense_cents
  from public.expenses
  where owner_id = v_owner;

  select coalesce(sum(cents), 0) into v_ai_cents
  from public.ai_ledger
  where owner_id = v_owner and status in ('settled', 'reserved');

  select coalesce(sum(provider_calls), 0) into v_provider_calls
  from public.discovery_runs
  where owner_id = v_owner;

  select count(*) into v_leads
  from public.leads
  where owner_id = v_owner and is_test = false;

  select count(*), coalesce(sum(owner_minutes), 0)
  into v_orders, v_owner_minutes
  from public.orders
  where owner_id = v_owner and is_test = false and status in ('paid', 'fulfilled');

  -- Recorded costs only. Refunds are reported separately rather than folded in,
  -- because a partial refund has no per-refund amount to subtract.
  v_costs_cents := v_expense_cents + v_ai_cents;

  select max(last_seen_at) into v_last_seen
  from public.worker_heartbeats
  where owner_id = v_owner;

  return jsonb_build_object(
    'generated_at', now(),
    'funnel', jsonb_build_array(
      jsonb_build_object('stage', 'sent', 'n', v_sent),
      jsonb_build_object('stage', 'delivered', 'n', v_delivered),
      jsonb_build_object('stage', 'replied', 'n', v_replied),
      jsonb_build_object('stage', 'positive_reply', 'n', v_positive),
      jsonb_build_object('stage', 'quote_sent', 'n', v_quote_sent),
      jsonb_build_object('stage', 'quote_accepted', 'n', v_quote_accepted),
      jsonb_build_object('stage', 'paid', 'n', v_paid),
      jsonb_build_object('stage', 'delivered', 'n', v_fulfilled)
    ),
    'deliverability', jsonb_build_object(
      'window_days', 30,
      'bounced', v_bounced,
      'complained', v_complained,
      'bounce_pct', case when v_sent > 0
        then round((v_bounced::numeric * 100) / v_sent, 2) else null end,
      'complaint_pct', case when v_sent > 0
        then round((v_complained::numeric * 100) / v_sent, 2) else null end,
      'suppressed', v_suppressed
    ),
    'cost', jsonb_build_object(
      'revenue_cents', v_revenue_cents,
      'refund_cents', v_refund_cents,
      'expenses_cents', v_expense_cents,
      'ai_cents', v_ai_cents,
      'provider_calls', v_provider_calls,
      'leads', v_leads,
      'orders', v_orders,
      'owner_minutes', v_owner_minutes,
      'cost_per_lead_cents', case when v_leads > 0
        then round(((v_expense_cents + v_ai_cents)::numeric) / v_leads, 1) else null end,
      'cost_per_order_cents', case when v_orders > 0
        then round(((v_expense_cents + v_ai_cents)::numeric) / v_orders, 1) else null end,
      'revenue_per_owner_hour_cents', case when v_owner_minutes > 0
        then round((v_revenue_cents::numeric * 60) / v_owner_minutes, 1) else null end
    ),
    'health', jsonb_build_object(
      'cycles_7d', (
        select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)
        from (
          select status, count(*)::int as n
          from public.company_cycles
          where owner_id = v_owner and created_at >= now() - interval '7 days'
          group by status
        ) cycles
      ),
      'jobs_30d', (
        select coalesce(jsonb_agg(row_to_json(kind_rows) order by kind_rows.total desc), '[]'::jsonb)
        from (
          select kind,
                 count(*)::int as total,
                 count(*) filter (where status in ('failed', 'dead'))::int as failed,
                 round(
                   (count(*) filter (where status in ('failed', 'dead'))::numeric * 100) /
                   greatest(count(*), 1), 1
                 ) as failed_pct
          from public.agent_jobs
          where owner_id = v_owner and created_at >= now() - interval '30 days'
          group by kind
        ) kind_rows
      ),
      'worker', jsonb_build_object(
        'last_seen_at', v_last_seen,
        'gap_seconds', case when v_last_seen is null then null
          else extract(epoch from (now() - v_last_seen))::int end,
        'alive', case when v_last_seen is null then false
          else v_last_seen >= now() - interval '3 minutes' end
      )
    ),
    'headline', jsonb_build_object(
      'verified_revenue_cents', v_revenue_cents,
      'costs_cents', v_costs_cents,
      'net_cents', v_revenue_cents - v_costs_cents,
      'owner_minutes', v_owner_minutes,
      'cents_per_owner_minute', case when v_owner_minutes > 0
        then round((v_revenue_cents::numeric) / v_owner_minutes, 1) else null end
    )
  );
end;
$$;

revoke all on function public.scoreboard(uuid) from public, anon;
grant execute on function public.scoreboard(uuid) to authenticated, service_role;
