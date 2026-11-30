-- ---------------------------------------------------------------------------
-- Phase 6 — controlled live sending (autonomy roadmap).
--
-- Three things, none of which sends email and none of which spends money:
--
--   1. A *derived* ramp. No timer, no state row, no scheduler: the step is a
--      pure function of the send history and the trailing clean-day streak, so
--      it cannot drift, advance twice or need recovery after a crash.
--
--          5/day  — fewer than 3 clean days
--          10/day — 3 clean days
--          20/day — 6 clean days (three per step, as the roadmap asks)
--
--      A clean day is a UTC day with at least one real (non-test) send, no
--      complaint, and a bounce rate under 2%. Days with no sends are skipped:
--      an idle weekend neither advances the ramp nor resets it. A breaker trip
--      makes the day it happened on unclean, which drops the step back to 5 by
--      itself — the roadmap's "regress automatically on breaker trips".
--
--   2. `email_ramp_enabled` (off by default) opts the owner in. When it is on,
--      `email_send_allowance` reports `least(daily_email_cap, step)` as the
--      daily cap, so the ramp can only lower an owner's cap, never raise it.
--      The worker reads the same function, so the app and the send gate cannot
--      disagree.
--
--   3. `auto_send_outreach` cannot be turned on early. The roadmap allows it
--      only after 50 approved sends, no validator override and a clean breaker
--      record; a trigger on business_settings refuses the flip until then and
--      says what is missing. Turning it off is never blocked.
--
-- Additive only: one new column with a default that preserves today's
-- behaviour, new functions, and a trigger that only fires on the arm action.
-- ---------------------------------------------------------------------------

alter table public.business_settings
  add column if not exists email_ramp_enabled boolean not null default false;

comment on column public.business_settings.email_ramp_enabled is
  'Phase 6: when true the daily email cap is least(daily_email_cap, the derived ramp step). Never raises a cap.';

-- ---------------------------------------------------------------------------
-- email_ramp_evidence — the numbers behind the step.
--
-- Internal: it trusts its caller for authorization. `email_ramp_state` is the
-- owner-facing wrapper, and the guard trigger is security definer.
-- ---------------------------------------------------------------------------
create or replace function public.email_ramp_evidence(p_owner_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_approved integer := 0;
  v_overrides integer := 0;
  v_sent_30d integer := 0;
  v_bounced_30d integer := 0;
  v_complaints_30d integer := 0;
  v_bounce_rate numeric := 0;
  v_breaker_clear boolean := true;
  v_clean integer := 0;
  v_day date;
  v_checked integer := 0;
  v_sent integer;
  v_bounced integer;
  v_complaints integer;
  v_step integer := 5;
  v_ready boolean := false;
  v_missing text[] := '{}';
begin
  -- Approved sends: the message was approved by the owner (or the armed
  -- auto-send) and actually left. Test sends never count.
  select count(*) into v_approved
  from public.outreach_messages m
  where m.owner_id = p_owner_id
    and m.is_test = false
    and m.approved_at is not null
    and m.status in ('sent', 'replied', 'bounced');

  -- A citation override would be a model-arm draft approved with no citations.
  -- The phase-5 guard never produces one (a rejected sentence becomes a
  -- template draft), so this reads zero unless a row was edited by hand.
  select count(*) into v_overrides
  from public.outreach_messages m
  where m.owner_id = p_owner_id
    and m.is_test = false
    and m.variant = 'llm'
    and m.approved_at is not null
    and m.citations is null;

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

  -- The phase-0 floor (10 sends) still protects a new account from one unlucky
  -- bounce counting as a 3% failure.
  v_breaker_clear := v_complaints_30d = 0
    and (v_sent_30d < 10 or v_bounce_rate <= 0.03);

  -- Trailing clean-day streak, ending yesterday. Today is excluded because it
  -- is still in progress: a day is judged once it is over.
  v_day := (now() at time zone 'utc')::date - 1;
  while v_checked < 30 loop
    v_checked := v_checked + 1;

    select count(*) into v_sent
    from public.outreach_messages m
    where m.owner_id = p_owner_id
      and m.is_test = false
      and m.status in ('sent', 'replied', 'bounced')
      and (m.sent_at at time zone 'utc')::date = v_day;

    select count(*) into v_bounced
    from public.email_events e
    where e.owner_id = p_owner_id
      and e.kind = 'bounced'
      and (e.created_at at time zone 'utc')::date = v_day
      and not exists (
        select 1 from public.outreach_messages m
        where m.id = e.message_id and m.is_test = true
      );

    select count(*) into v_complaints
    from public.email_events e
    where e.owner_id = p_owner_id
      and e.kind = 'complained'
      and (e.created_at at time zone 'utc')::date = v_day
      and not exists (
        select 1 from public.outreach_messages m
        where m.id = e.message_id and m.is_test = true
      );

    -- A day with no activity at all is not evidence: skip it untouched.
    if v_sent = 0 and v_bounced = 0 and v_complaints = 0 then
      v_day := v_day - 1;
      continue;
    end if;

    if v_complaints > 0 then
      exit;
    end if;
    if v_sent = 0 or v_bounced::numeric / v_sent >= 0.02 then
      exit;
    end if;

    v_clean := v_clean + 1;
    v_day := v_day - 1;
  end loop;

  if v_clean >= 6 then
    v_step := 20;
  elsif v_clean >= 3 then
    v_step := 10;
  end if;

  -- A trip today is still a trip. The roadmap regresses on the breaker
  -- immediately, whether or not the day it happened on has been judged yet.
  if not v_breaker_clear then
    v_step := 5;
  end if;

  if v_approved < 50 then
    v_missing := v_missing || format('%s more approved sends', 50 - v_approved);
  end if;
  if v_overrides > 0 then
    v_missing := v_missing || format('%s citation override(s) to explain', v_overrides);
  end if;
  if not v_breaker_clear then
    v_missing := v_missing || 'a clean breaker record'::text;
  end if;
  if v_clean < 3 then
    v_missing := v_missing || format('%s more clean day(s)', 3 - v_clean);
  end if;

  v_ready := v_approved >= 50 and v_overrides = 0 and v_breaker_clear and v_clean >= 3;

  return jsonb_build_object(
    'approvedSends', v_approved,
    'overrides', v_overrides,
    'cleanDays', v_clean,
    'step', v_step,
    'breakerClear', v_breaker_clear,
    'bounceRate', v_bounce_rate,
    'bounces', v_bounced_30d,
    'complaints', v_complaints_30d,
    'samples', v_sent_30d,
    'windowDays', 30,
    'autoSendReady', v_ready,
    'missing', to_jsonb(v_missing)
  );
end;
$$;

revoke all on function public.email_ramp_evidence(uuid) from public, anon, authenticated;
grant execute on function public.email_ramp_evidence(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- email_ramp_state — the owner-facing read.
-- ---------------------------------------------------------------------------
create or replace function public.email_ramp_state(p_owner_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(p_owner_id, auth.uid());
  v_enabled boolean;
  v_cap integer;
  v_evidence jsonb;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;
  if not (public.is_service_request() or auth.uid() = v_owner) then
    raise exception 'the send ramp is readable by the owner or the worker only';
  end if;

  select s.email_ramp_enabled, s.daily_email_cap
  into v_enabled, v_cap
  from public.business_settings s
  where s.owner_id = v_owner;

  if v_cap is null then
    raise exception 'unknown owner';
  end if;

  v_evidence := public.email_ramp_evidence(v_owner);

  return v_evidence || jsonb_build_object(
    'enabled', coalesce(v_enabled, false),
    'dailyCapSetting', v_cap,
    'effectiveDailyCap', least(v_cap, (v_evidence ->> 'step')::integer)
  );
end;
$$;

revoke all on function public.email_ramp_state(uuid) from public, anon;
grant execute on function public.email_ramp_state(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- email_send_allowance — unchanged, except that the ramp can lower the cap.
--
-- `dailyCap` is now the cap that applies (the ramp included) and
-- `dailyCapSetting` is the owner's number as typed. The ramp block is reported
-- so the app can explain a cap it did not set, and `allowed` is unchanged so
-- nothing downstream has to learn a new field.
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
  v_effective_cap integer;
  v_ramp jsonb := null;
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

  -- Phase 6: the ramp only ever lowers the cap the owner set.
  v_effective_cap := v_settings.daily_email_cap;
  if coalesce(v_settings.email_ramp_enabled, false) then
    v_ramp := public.email_ramp_evidence(p_owner_id);
    v_effective_cap := least(v_effective_cap, (v_ramp ->> 'step')::integer);
  end if;

  v_postal := nullif(btrim(coalesce(v_settings.postal_address, '')), '');
  v_sender := nullif(btrim(coalesce(v_settings.sender_name, '')), '');

  v_remaining_today := greatest(0, v_effective_cap - v_sent_today);
  v_remaining_week := greatest(0, v_settings.weekly_email_cap - v_sent_week);

  if not v_settings.email_enabled then
    v_reason := 'Email is switched off in company settings.';
  elsif v_postal is null then
    v_reason := 'No postal address is set, so no cold email can be sent.';
  elsif v_sender is null then
    v_reason := 'No sender name is set, so no cold email can be sent.';
  elsif v_breaker_tripped then
    v_reason := v_breaker_reason;
  elsif v_effective_cap <= 0 then
    v_reason := 'The daily email cap is zero.';
  elsif v_settings.weekly_email_cap <= 0 then
    v_reason := 'The weekly email cap is zero.';
  elsif v_remaining_today <= 0 then
    v_reason := format('The daily email cap (%s) is already reached.', v_effective_cap);
  elsif v_remaining_week <= 0 then
    v_reason := format('The weekly email cap (%s) is already reached.', v_settings.weekly_email_cap);
  end if;

  return jsonb_build_object(
    'dailyCap', v_effective_cap,
    'dailyCapSetting', v_settings.daily_email_cap,
    'weeklyCap', v_settings.weekly_email_cap,
    'sentToday', v_sent_today,
    'sentThisWeek', v_sent_week,
    'remainingToday', v_remaining_today,
    'remainingThisWeek', v_remaining_week,
    'senderNameSet', v_sender is not null,
    'postalAddressSet', v_postal is not null,
    'breaker', v_breaker_detail,
    'ramp', v_ramp,
    'allowed', v_reason is null,
    'reason', v_reason
  );
end;
$$;

revoke all on function public.email_send_allowance(uuid) from public;
grant execute on function public.email_send_allowance(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The arm guard.
--
-- The roadmap: "Owner enables auto_send_outreach only after 50 approved sends
-- with zero validator overrides and a clean breaker record." That is a
-- precondition on the flip, not a toggle permission, so it lives here where
-- neither the app nor a stray script can skip it. Disarming is never blocked.
-- ---------------------------------------------------------------------------
create or replace function public.guard_auto_send_outreach()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_evidence jsonb;
  v_missing text;
begin
  if not coalesce(new.auto_send_outreach, false) then
    return new;
  end if;
  if tg_op = 'UPDATE' and coalesce(old.auto_send_outreach, false) then
    return new;
  end if;

  v_evidence := public.email_ramp_evidence(new.owner_id);

  if coalesce((v_evidence ->> 'autoSendReady')::boolean, false) then
    return new;
  end if;

  select string_agg(item, ', ') into v_missing
  from jsonb_array_elements_text(v_evidence -> 'missing') as item;

  raise exception
    'Auto-send stays off until the controlled-sending gate is met. Still needed: %.',
    coalesce(v_missing, 'the phase 6 exit test')
    using
      errcode = 'check_violation',
      hint = 'Approve drafts by hand for now. The send ramp raises the daily cap as clean days accumulate.';
end;
$$;

drop trigger if exists business_settings_guard_auto_send on public.business_settings;
create trigger business_settings_guard_auto_send
  before insert or update on public.business_settings
  for each row execute function public.guard_auto_send_outreach();
