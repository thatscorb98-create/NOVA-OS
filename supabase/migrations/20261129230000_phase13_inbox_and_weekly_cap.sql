-- ---------------------------------------------------------------------------
-- Phase 13 — Reply polling and the weekly send limit
--
-- Two gaps closed here:
--
--   1. Replies only arrived when AgentMail's webhook reached us. If the hook
--      is not configured (or it drops an event), a real reply sat unseen. The
--      `closer.check_inbox` job now polls the inbox and records replies through
--      the same `record_email_event` function the webhook uses, so the deal
--      stage, intent and suppression behaviour stay identical.
--   2. Only a daily email cap existed. A paused-then-resumed company could send
--      a full day's batch twice within an hour. `weekly_email_cap` is a second
--      hard limit over a rolling seven days.
-- ---------------------------------------------------------------------------

alter table public.business_settings
  add column if not exists weekly_email_cap integer not null default 100
    check (weekly_email_cap between 0 and 5000);

comment on column public.business_settings.weekly_email_cap is
  'Rolling seven-day outbound limit. Enforced in relay.send_email/relay.auto_send alongside the daily cap.';

create index if not exists outreach_messages_sent_idx
  on public.outreach_messages (owner_id, sent_at desc)
  where status = 'sent';

-- ---------------------------------------------------------------------------
-- email_send_allowance — the one place that answers "may this owner send now?"
-- Reads only counts; it never sends or mutates anything.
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

  v_remaining_today := greatest(0, v_settings.daily_email_cap - v_sent_today);
  v_remaining_week := greatest(0, v_settings.weekly_email_cap - v_sent_week);

  if not v_settings.email_enabled then
    v_reason := 'Email is switched off in company settings.';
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
    'allowed', v_reason is null,
    'reason', v_reason
  );
end;
$$;

revoke all on function public.email_send_allowance(uuid) from public;
grant execute on function public.email_send_allowance(uuid) to authenticated, service_role;
