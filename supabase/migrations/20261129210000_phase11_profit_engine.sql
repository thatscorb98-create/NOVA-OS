-- ---------------------------------------------------------------------------
-- Phase 11 — Profit Engine
--
-- Three things the Profit Engine needs that the earlier phases did not store:
--
--   1. What the owner is looking for: which criteria a prospect should match,
--      and an optional free-text query that overrides the industry/area text.
--      A qualification threshold of 70 and a 100-lead day are the defaults the
--      engine is described with; an existing row keeps its own values.
--   2. What was actually observed on a lead's site. `leads.signals` holds those
--      observations so a score can be explained later, and so a criterion that
--      needs a provider we do not have (Google reviews) is stored as unknown
--      rather than guessed.
--   3. The numbers for the dashboard: leads, emails, replies, quotes, closed
--      deals, revenue and costs, plus the two ratios that can be computed from
--      them. Nothing here is invented: every figure is a count over real rows.
-- ---------------------------------------------------------------------------

alter table public.business_settings
  alter column score_threshold set default 70,
  alter column daily_lead_cap set default 100,
  add column if not exists lead_criteria text[] not null
    default array['outdated_site', 'unanswered_reviews', 'no_ai_offer']::text[],
  add column if not exists discovery_query text;

comment on column public.business_settings.lead_criteria is
  'Which prospect criteria the run searches for: outdated_site, unanswered_reviews, no_ai_offer. The discovery query is shaped from these and the score rewards observed matches.';
comment on column public.business_settings.discovery_query is
  'Optional free-text discovery query. When set it replaces the industry/area seed of the search query.';

alter table public.leads
  add column if not exists signals jsonb;

comment on column public.leads.signals is
  'What research actually observed (outdated_site, no_ai_offer, unanswered_reviews). null means not observed; it never means false.';

-- ---------------------------------------------------------------------------
-- nova_conversion_metrics — the Profit Engine dashboard
--
-- SECURITY DEFINER, and every count filters owner_id. App sessions may only ask
-- for their own owner; the worker asks with the service role.
--
-- Definitions, so the numbers cannot drift:
--   contacted   an outreach message that left the building (sent/replied/bounced)
--   replied     an outreach message whose thread received a reply
--   quote sent  a quote with sent_at
--   accepted    a quote with accepted_at
--   closed      a deal in the won stage
--   revenue     paid order amount_cents
--   cost        expenses incurred in the window
-- ---------------------------------------------------------------------------
create or replace function public.nova_conversion_metrics(p_owner_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(p_owner_id, auth.uid());
  v_day timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  v_week timestamptz := v_day - interval '6 days';
  v_contacted_week integer;
  v_closed_week integer;
  v_quotes_accepted_week integer;
  v_orders_week integer;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  if not public.is_service_request() and v_owner <> auth.uid() then
    raise exception 'not allowed to read another owner metrics';
  end if;

  select count(*) filter (where status in ('sent', 'replied', 'bounced') and sent_at >= v_week)
    into v_contacted_week
  from public.outreach_messages
  where owner_id = v_owner;

  select count(*) filter (where updated_at >= v_week)
    into v_closed_week
  from public.deals
  where owner_id = v_owner and stage = 'won';

  select count(*) filter (where accepted_at >= v_week)
    into v_quotes_accepted_week
  from public.quotes
  where owner_id = v_owner;

  select count(*) filter (where paid_at >= v_week)
    into v_orders_week
  from public.orders
  where owner_id = v_owner;

  return jsonb_build_object(
    'day', to_char(v_day at time zone 'utc', 'YYYY-MM-DD'),
    'leads_today', (
      select count(*) from public.leads
      where owner_id = v_owner and discovered_at >= v_day
    ),
    'leads_week', (
      select count(*) from public.leads
      where owner_id = v_owner and discovered_at >= v_week
    ),
    'leads_total', (
      select count(*) from public.leads where owner_id = v_owner
    ),
    'qualified_total', (
      select count(*) from public.leads
      where owner_id = v_owner and status = 'qualified'
    ),
    'emails_sent_today', (
      select count(*) from public.outreach_messages
      where owner_id = v_owner
        and status in ('sent', 'replied', 'bounced')
        and sent_at >= v_day
    ),
    'emails_sent_week', v_contacted_week,
    'replies_week', (
      select count(*) from public.outreach_messages
      where owner_id = v_owner and status = 'replied' and sent_at >= v_week
    ),
    'quotes_sent_week', (
      select count(*) from public.quotes
      where owner_id = v_owner and sent_at >= v_week
    ),
    'quotes_accepted_week', v_quotes_accepted_week,
    'deals_won_week', v_closed_week,
    'orders_week', v_orders_week,
    'revenue_cents_week', (
      select coalesce(sum(amount_cents), 0) from public.orders
      where owner_id = v_owner
        and status in ('paid', 'fulfilled', 'partially_refunded', 'refunded')
        and paid_at >= v_week
    ),
    'revenue_cents_total', (
      select coalesce(sum(amount_cents), 0) from public.orders
      where owner_id = v_owner and status <> 'refunded'
    ),
    'cost_cents_week', (
      select coalesce(sum(amount_cents), 0) from public.expenses
      where owner_id = v_owner and incurred_on >= (current_date - 6)
    ),
    'cost_cents_total', (
      select coalesce(sum(amount_cents), 0) from public.expenses
      where owner_id = v_owner
    ),
    -- reply and close rates over the last seven days; null when the
    -- denominator is zero, so the app can say "no sends yet" instead of 0%.
    'reply_rate', case
      when v_contacted_week = 0 then null
      else round((
        select count(*)::numeric from public.outreach_messages
        where owner_id = v_owner and status = 'replied' and sent_at >= v_week
      ) / v_contacted_week, 3)
    end,
    'close_rate', case
      when v_contacted_week = 0 then null
      else round(v_closed_week::numeric / v_contacted_week, 3)
    end,
    'quote_close_rate', case
      when v_quotes_accepted_week = 0 then null
      else round(v_orders_week::numeric / v_quotes_accepted_week, 3)
    end,
    'computed_at', now()
  );
end;
$$;

revoke all on function public.nova_conversion_metrics(uuid) from public, anon;
grant execute on function public.nova_conversion_metrics(uuid) to authenticated, service_role;
