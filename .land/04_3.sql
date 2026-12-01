-- 3. ai_settle — the day gets the real cost, not the estimate --------------
create or replace function public.ai_settle(
  p_ledger_id uuid,
  p_tokens_in integer default 0,
  p_tokens_out integer default 0,
  p_cents integer default null,
  p_output jsonb default null,
  p_validator text default 'skipped',
  p_validator_reason text default null,
  p_latency_ms integer default null,
  p_attempts integer default 1
)
returns public.ai_ledger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.ai_ledger;
  v_cents integer;
  v_delta integer;
  v_output jsonb;
begin
  if not public.is_service_request() then
    raise exception 'model calls are settled by the worker only';
  end if;

  if p_validator not in ('pass', 'fail', 'skipped') then
    raise exception 'unknown validator result "%"', p_validator;
  end if;

  select * into v_row
  from public.ai_ledger
  where id = p_ledger_id
    and status = 'reserved'
  for update;

  if v_row.id is null then
    raise exception 'only a reserved model call can be settled';
  end if;

  v_cents := greatest(0, coalesce(p_cents, v_row.cents));
  v_delta := v_cents - v_row.cents;

  -- The day was charged the estimate at reserve time. Swap it for the real
  -- cost and add the real tokens. See the midnight edge in the header.
  perform public.daily_spend_reconcile(
    v_row.owner_id,
    v_row.cents,
    v_cents,
    greatest(0, coalesce(p_tokens_in, 0)),
    greatest(0, coalesce(p_tokens_out, 0))
  );

  update public.business_settings
  set ai_spend_cents = greatest(0, ai_spend_cents + v_delta)
  where owner_id = v_row.owner_id;

  v_output := case
    when p_output is null then null
    when length(p_output::text) > 8000 then jsonb_build_object(
      'truncated', true,
      'chars', length(p_output::text)
    )
    else p_output
  end;

  update public.ai_ledger
  set tokens_in = greatest(0, coalesce(p_tokens_in, 0)),
      tokens_out = greatest(0, coalesce(p_tokens_out, 0)),
      cents = v_cents,
      status = 'settled',
      settled_at = now(),
      output = v_output,
      validator = p_validator,
      validator_reason = left(p_validator_reason, 400),
      latency_ms = p_latency_ms,
      attempts = greatest(1, coalesce(p_attempts, 1))
  where id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

comment on function public.ai_settle(uuid, integer, integer, integer, jsonb, text, text, integer, integer) is
  'Reconciles a reserved call with what it really cost: the ledger, the lifetime spend and the day total. Service role only.';

-- 4. Execute privileges ----------------------------------------------------
-- `create or replace` keeps the existing ACLs; these are repeated so a fresh
-- database that applies only this file still has them.
revoke all on function public.ai_reserve(uuid, uuid, text, text, text, text, integer, text[])
  from public, anon, authenticated;
grant execute on function public.ai_reserve(uuid, uuid, text, text, text, text, integer, text[])
  to service_role;

revoke all on function public.ai_settle(uuid, integer, integer, integer, jsonb, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.ai_settle(uuid, integer, integer, integer, jsonb, text, text, integer, integer)
  to service_role;
