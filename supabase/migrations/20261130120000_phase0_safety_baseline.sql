-- ---------------------------------------------------------------------------
-- Phase 0 — Safety baseline (autonomy roadmap)
--
-- Nothing here sends email and nothing here spends money. This migration makes
-- the send path able to refuse on four new grounds, and makes test data
-- separable from real data:
--
--   1. `is_test` on leads, deals, outreach_messages and orders. Every metric
--      query in this repo excludes it, so a rehearsal can never inflate the
--      funnel or the revenue numbers.
--   2. `sender_name`, `postal_address` and `reply_to` on business_settings.
--      The first two are required by the send gate: a cold email without a
--      real postal address and a named sender is unlawful in the US and is
--      refused before any provider call.
--   3. A deliverability breaker. `email_send_allowance` now also reads the
--      trailing 30-day bounce rate and complaint count, and reports a tripped
--      breaker as a blocked reason. The worker stores the trip in
--      `email_breaker` and records a blocked `company_cycles` row, so the app
--      and the cycle history show the same reason.
--   4. `business_health` returns the three compliance fields and the geography
--      list, so the app can show what the gate will enforce.
--
-- Additive only: no column is dropped, no existing row is rewritten, and the
-- defaults leave every switch exactly as it was (email still off).
-- ---------------------------------------------------------------------------

-- 1. is_test -----------------------------------------------------------------
alter table public.leads
  add column if not exists is_test boolean not null default false;
alter table public.deals
  add column if not exists is_test boolean not null default false;
alter table public.outreach_messages
  add column if not exists is_test boolean not null default false;
alter table public.orders
  add column if not exists is_test boolean not null default false;

comment on column public.leads.is_test is
  'Owner-started rehearsal data. Excluded from every metric and every revenue figure.';
comment on column public.outreach_messages.is_test is
  'Copied from the lead when the draft is written. Excluded from the funnel and the breaker.';

create index if not exists leads_live_idx
  on public.leads (owner_id, status, discovered_at desc)
  where is_test = false;
create index if not exists outreach_messages_live_idx
  on public.outreach_messages (owner_id, sent_at desc)
  where is_test = false;

-- 2. Compliance footer fields ------------------------------------------------
alter table public.business_settings
  add column if not exists sender_name text,
  add column if not exists postal_address text,
  add column if not exists reply_to text;

comment on column public.business_settings.sender_name is
  'The person the email is from. Empty means the send gate refuses every cold email.';
comment on column public.business_settings.postal_address is
  'Physical mailing address appended to every outbound email. Empty blocks sending.';
comment on column public.business_settings.reply_to is
  'Optional Reply-To address and the List-Unsubscribe mailto target.';

-- A configured address is trimmed: a field of spaces is the same as empty.
create or replace function public.clean_compliance_field()
returns trigger
language plpgsql
as $$
begin
  new.sender_name := nullif(btrim(coalesce(new.sender_name, '')), '');
  new.postal_address := nullif(btrim(coalesce(new.postal_address, '')), '');
  new.reply_to := nullif(lower(btrim(coalesce(new.reply_to, ''))), '');
  return new;
end;
$$;

drop trigger if exists business_settings_clean_compliance on public.business_settings;
create trigger business_settings_clean_compliance
  before insert or update on public.business_settings
  for each row execute function public.clean_compliance_field();

-- 3. Deliverability breaker --------------------------------------------------
create table if not exists public.email_breaker (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  tripped_at timestamptz not null default now(),
  reason text not null check (length(btrim(reason)) > 0),
  detail jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

comment on table public.email_breaker is
  'One row per owner while sending is auto-paused. Written by the worker when the computed breaker trips; deleted by the worker when it clears.';

alter table public.email_breaker enable row level security;

drop policy if exists email_breaker_select on public.email_breaker;
create policy email_breaker_select on public.email_breaker
  for select to authenticated using (owner_id = auth.uid());

revoke all on public.email_breaker from anon, authenticated;
grant select on public.email_breaker to authenticated;

-- record_email_breaker — service-role only upsert of the current trip.
create or replace function public.record_email_breaker(
  p_owner_id uuid,
  p_reason text,
  p_detail jsonb default '{}'::jsonb
)
returns public.email_breaker
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.email_breaker;
begin
  if not public.is_service_request() then
    raise exception 'the breaker is written by the worker only';
  end if;

  insert into public.email_breaker (owner_id, reason, detail)
  values (p_owner_id, left(coalesce(p_reason, 'breaker tripped'), 400), coalesce(p_detail, '{}'::jsonb))
  on conflict (owner_id) do update
    set reason = excluded.reason,
        detail = excluded.detail,
        updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- clear_email_breaker — the worker removes the row once the computed state is clear.
create or replace function public.clear_email_breaker(p_owner_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_service_request() then
    raise exception 'the breaker is cleared by the worker only';
  end if;

  delete from public.email_breaker where owner_id = p_owner_id;
  return true;
end;
$$;

revoke all on function public.record_email_breaker(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_email_breaker(uuid, text, jsonb) to service_role;

revoke all on function public.clear_email_breaker(uuid) from public, anon, authenticated;
grant execute on function public.clear_email_breaker(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- email_send_allowance — the one place that answers "may this owner send now?"
--
-- Unchanged for the caps, and extended with the deliverability breaker:
--
--   bounce rate  = bounced events / sends in the trailing 30 days
--   complaints   = complaint events in the trailing 30 days
--   tripped      = complaints > 0, or (sends >= 10 and bounce rate > 3%)
--
-- The 10-send floor exists so a single bounce out of three sends (33%) does
-- not stop a new account; the roadmap's 4%-of-a-batch case still trips.
-- Test sends (`is_test`) are excluded from both numbers.
-- ---------------------------------------------------------------------------
create or replace function public.email_send_allowance(p_owner_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.business_settings;
  v_sent_today integer := 0;
  v_sent_week integer := 0;
  v_remaining_today integer := 0;
  v_remaining_week integer := 0;
  v_sent_30d integer := 0;
  v_bounced_30d integer := 0;
  v_complaints_30d integer := 0;
  v_bounce_rate numeric := 0;
  v_breaker_tripped boolean := false;
  v_breaker_reason text := null;
  v_breaker_detail jsonb := '{}'::jsonb;
  v_postal text;
  v_sender text;
  v_reason text := null;
begin
  if not (public.is_service_request() or auth.uid() = p_owner_id) then
    raise exception 'email allowance is readable by the owner or the worker only';
  end if;

  select * into v_settings from public.business_settings where owner_id = p_owner_id;
  if v_settings.owner_id is null then
    raise exception 'unknown owner';
  end if;

  select count(*) into v_sent_today
  from public.outreach_messages
  where owner_id = p_owner_id
    and status = 'sent'
    and sent_at >= date_trunc('day', now());

  select count(*) into v_sent_week
  from public.outreach_messages
  where owner_id = p_owner_id
    and status = 'sent'
    and sent_at >= now() - interval '7 days';

  select count(*) into v_sent_30d
  from public.outreach_messages
  where owner_id = p_owner_id
    and status in ('sent', 'replied', 'bounced')
    and is_test = false
    and sent_at >= now() - interval '30 days';

  select count(*) into v_bounced_30d
  from public.email_events e
  where e.owner_id = p_owner_id
    and e.kind = 'bounced'
    and e.created_at >= now() - interval '30 days'
    and not exists (
      select 1 from public.outreach_messages m
      where m.id = e.message_id and m.is_test = true
    );

  select count(*) into v_complaints_30d
  from public.email_events e
  where e.owner_id = p_owner_id
    and e.kind = 'complained'
    and e.created_at >= now() - interval '30 days'
    and not exists (
      select 1 from public.outreach_messages m
      where m.id = e.message_id and m.is_test = true
    );

  if v_sent_30d > 0 then
    v_bounce_rate := round(v_bounced_30d::numeric / v_sent_30d, 4);
  end if;

  if v_complaints_30d > 0 then
    v_breaker_tripped := true;
    v_breaker_reason := format(
      'Sending is paused: %s spam complaint(s) in the last 30 days.',
      v_complaints_30d
    );
  elsif v_sent_30d >= 10 and v_bounce_rate > 0.03 then
    v_breaker_tripped := true;
    v_breaker_reason := format(
      'Sending is paused: the bounce rate is %s%% over the last 30 days (limit 3%%).',
      round(v_bounce_rate * 100, 1)
    );
  end if;

  v_breaker_detail := jsonb_build_object(
    'tripped', v_breaker_tripped,
    'bounceRate', v_bounce_rate,
    'bounces', v_bounced_30d,
    'complaints', v_complaints_30d,
    'samples', v_sent_30d,
    'windowDays', 30,
    'reason', v_breaker_reason
  );

  v_postal := nullif(btrim(coalesce(v_settings.postal_address, '')), '');
  v_sender := nullif(btrim(coalesce(v_settings.sender_name, '')), '');

  v_remaining_today := greatest(0, v_settings.daily_email_cap - v_sent_today);
  v_remaining_week := greatest(0, v_settings.weekly_email_cap - v_sent_week);

  if not v_settings.email_enabled then
    v_reason := 'Email is switched off in company settings.';
  elsif v_postal is null then
    v_reason := 'No postal address is set, so no cold email can be sent.';
  elsif v_sender is null then
    v_reason := 'No sender name is set, so no cold email can be sent.';
  elsif v_breaker_tripped then
    v_reason := v_breaker_reason;
  elsif v_settings.daily_email_cap <= 0 then
    v_reason := 'The daily email cap is zero.';
  elsif v_settings.weekly_email_cap <= 0 then
    v_reason := 'The weekly email cap is zero.';
  elsif v_remaining_today <= 0 then
    v_reason := format('The daily email cap (%s) is already reached.', v_settings.daily_email_cap);
  elsif v_remaining_week <= 0 then
    v_reason := format('The weekly email cap (%s) is already reached.', v_settings.weekly_email_cap);
  end if;

  return jsonb_build_object(
    'dailyCap', v_settings.daily_email_cap,
    'weeklyCap', v_settings.weekly_email_cap,
    'sentToday', v_sent_today,
    'sentThisWeek', v_sent_week,
    'remainingToday', v_remaining_today,
    'remainingThisWeek', v_remaining_week,
    'senderNameSet', v_sender is not null,
    'postalAddressSet', v_postal is not null,
    'breaker', v_breaker_detail,
    'allowed', v_reason is null,
    'reason', v_reason
  );
end;
$$;

revoke all on function public.email_send_allowance(uuid) from public;
grant execute on function public.email_send_allowance(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- nova_conversion_metrics — same numbers, with rehearsal rows excluded.
--
-- `is_test` is filtered everywhere a count or a sum is taken, so the funnel
-- cannot be padded by a rehearsal. The shape of the JSON is unchanged.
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
  where owner_id = v_owner and is_test = false;

  select count(*) filter (where updated_at >= v_week)
    into v_closed_week
  from public.deals
  where owner_id = v_owner and stage = 'won' and is_test = false;

  select count(*) filter (where accepted_at >= v_week)
    into v_quotes_accepted_week
  from public.quotes q
  where q.owner_id = v_owner
    and not exists (
      select 1 from public.deals d
      where d.owner_id = q.owner_id and d.lead_id = q.lead_id and d.is_test = true
    );

  select count(*) filter (where paid_at >= v_week)
    into v_orders_week
  from public.orders
  where owner_id = v_owner and is_test = false;

  return jsonb_build_object(
    'day', to_char(v_day at time zone 'utc', 'YYYY-MM-DD'),
    'leads_today', (
      select count(*) from public.leads
      where owner_id = v_owner and discovered_at >= v_day and is_test = false
    ),
    'leads_week', (
      select count(*) from public.leads
      where owner_id = v_owner and discovered_at >= v_week and is_test = false
    ),
    'leads_total', (
      select count(*) from public.leads where owner_id = v_owner and is_test = false
    ),
    'qualified_total', (
      select count(*) from public.leads
      where owner_id = v_owner and status = 'qualified' and is_test = false
    ),
    'emails_sent_today', (
      select count(*) from public.outreach_messages
      where owner_id = v_owner
        and is_test = false
        and status in ('sent', 'replied', 'bounced')
        and sent_at >= v_day
    ),
    'emails_sent_week', v_contacted_week,
    'replies_week', (
      select count(*) from public.outreach_messages
      where owner_id = v_owner and is_test = false
        and status = 'replied' and sent_at >= v_week
    ),
    'quotes_sent_week', (
      select count(*) from public.quotes q
      where q.owner_id = v_owner and q.sent_at >= v_week
        and not exists (
          select 1 from public.deals d
          where d.owner_id = q.owner_id and d.lead_id = q.lead_id and d.is_test = true
        )
    ),
    'quotes_accepted_week', v_quotes_accepted_week,
    'deals_won_week', v_closed_week,
    'orders_week', v_orders_week,
    'revenue_cents_week', (
      select coalesce(sum(amount_cents), 0) from public.orders
      where owner_id = v_owner
        and is_test = false
        and status in ('paid', 'fulfilled', 'partially_refunded', 'refunded')
        and paid_at >= v_week
    ),
    'revenue_cents_total', (
      select coalesce(sum(amount_cents), 0) from public.orders
      where owner_id = v_owner and is_test = false and status <> 'refunded'
    ),
    'cost_cents_week', (
      select coalesce(sum(amount_cents), 0) from public.expenses
      where owner_id = v_owner and incurred_on >= (current_date - 6)
    ),
    'cost_cents_total', (
      select coalesce(sum(amount_cents), 0) from public.expenses
      where owner_id = v_owner
    ),
    'reply_rate', case
      when v_contacted_week = 0 then null
      else round((
        select count(*)::numeric from public.outreach_messages
        where owner_id = v_owner and is_test = false
          and status = 'replied' and sent_at >= v_week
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

-- ---------------------------------------------------------------------------
-- business_health — unchanged, plus the compliance and geography fields the
-- compliance panel reads. Nothing secret is returned: these are the owner's own
-- settings, read by the owner's own session.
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
           weekly_email_cap,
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
           industries,
           geography,
           sender_name,
           postal_address,
           reply_to,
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

revoke all on function public.business_health() from public, anon;
grant execute on function public.business_health() to authenticated, service_role;
