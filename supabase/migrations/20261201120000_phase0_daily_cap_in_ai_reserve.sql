-- ---------------------------------------------------------------------------
-- Phase 0, step 4 (continued) — the daily cap folded into ai_reserve
--
-- Before this migration the daily cap was enforced only by callers that went
-- through `guardModelCall` and then reserved against `daily_spend` themselves.
-- That left the cap optional: any code path that called `structuredCall`
-- without the guard spent against the lifetime budget and was never counted
-- against the day.
--
-- `ai_reserve` is the function every model call already goes through, and it
-- already holds a row lock on the owner's settings. The daily cap belongs
-- there, in the same transaction:
--
--   ai_reserve  reserves the estimate against today's total under a row lock,
--               refuses with reason `daily_cap` when it would cross
--               `daily_cap_cents()`, and writes a `refused` ledger row like
--               every other refusal. A refusal moves no money and no total.
--   ai_settle   swaps the reserved estimate for the call's real cost and adds
--               its real tokens to the same day.
--   ai_fail     leaves the reservation charged, as before: a timeout may still
--               have been billed by the provider, and overstating spend is the
--               safe direction for a budget.
--   daily_cap_cents()
--               is the one place in SQL the cap is written down. It must equal
--               `DEFAULT_COST_LIMITS.maxCentsPerDay` in
--               `supabase/functions/_shared/tools/cost_guard.ts`; the local
--               Postgres suite asserts the SQL side and the guard's unit tests
--               assert the code side.
--
-- Two known edges, both bounded and stated rather than papered over:
--
--   * A call that reserves before UTC midnight and settles after it reconciles
--     against the new day, so the new day can be under-charged by at most one
--     call's estimate. The reconcile floors at zero, so it cannot go negative.
--   * `ai_fail` does not add tokens: it has no usage figures to add. Cents, the
--     thing the cap is measured in, stay charged.
--
-- Additive: three functions replaced, one added. No table, column or row is
-- rewritten.
-- ---------------------------------------------------------------------------

-- 1. The cap, written once ------------------------------------------------
create or replace function public.daily_cap_cents()
returns integer
language sql
immutable
as $$ select 100 $$;

comment on function public.daily_cap_cents() is
  'The hard daily model-spend cap per owner, in cents. Must equal DEFAULT_COST_LIMITS.maxCentsPerDay in supabase/functions/_shared/tools/cost_guard.ts.';

revoke all on function public.daily_cap_cents() from public;
grant execute on function public.daily_cap_cents() to authenticated, service_role;

-- 2. ai_reserve — the budget and the day, both under the owner's lock -------
create or replace function public.ai_reserve(
  p_owner_id uuid,
  p_job_id uuid default null,
  p_purpose text default 'other',
  p_model text default 'unknown',
  p_idempotency_key text default null,
  p_prompt_hash text default null,
  p_estimate_cents integer default 1,
  p_input_fact_ids text[] default '{}'::text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.business_settings;
  v_existing public.ai_ledger;
  v_row public.ai_ledger;
  v_estimate integer := greatest(1, coalesce(p_estimate_cents, 1));
  v_purpose text := left(coalesce(nullif(btrim(p_purpose), ''), 'other'), 80);
  v_model text := left(coalesce(nullif(btrim(p_model), ''), 'unknown'), 120);
  v_remaining integer;
  v_daily jsonb;
begin
  if not public.is_service_request() then
    raise exception 'model calls are reserved by the worker only';
  end if;

  if p_owner_id is null then
    raise exception 'a model call needs an owner';
  end if;

  if p_idempotency_key is null or length(btrim(p_idempotency_key)) = 0 then
    raise exception 'a model call needs an idempotency key';
  end if;

  -- One lock on the settings row from here to the end: two workers cannot both
  -- pass on the same remaining budget.
  select * into v_settings
  from public.business_settings
  where owner_id = p_owner_id
  for update;

  if v_settings.owner_id is null then
    raise exception 'no business settings exist for this owner';
  end if;

  select * into v_existing
  from public.ai_ledger
  where owner_id = p_owner_id
    and idempotency_key = btrim(p_idempotency_key)
  limit 1;

  if v_existing.id is not null then
    return jsonb_build_object(
      'ok', false,
      'reason', 'duplicate',
      'ledgerId', v_existing.id,
      'status', v_existing.status
    );
  end if;

  if not v_settings.ai_enabled then
    insert into public.ai_ledger (
      owner_id, job_id, purpose, model, cents, prompt_hash, status, error, input_fact_ids
    )
    values (
      p_owner_id, p_job_id, v_purpose, v_model, 0, p_prompt_hash, 'refused',
      'the ai kill switch is off', coalesce(p_input_fact_ids, '{}'::text[])
    )
    returning * into v_row;

    return jsonb_build_object(
      'ok', false,
      'reason', 'kill_switch',
      'ledgerId', v_row.id,
      'budgetCents', v_settings.ai_budget_cents,
      'spendCents', v_settings.ai_spend_cents
    );
  end if;

  if v_settings.ai_budget_cents <= 0
     or v_settings.ai_spend_cents + v_estimate > v_settings.ai_budget_cents then
    insert into public.ai_ledger (
      owner_id, job_id, purpose, model, cents, prompt_hash, status, error, input_fact_ids
    )
    values (
      p_owner_id, p_job_id, v_purpose, v_model, 0, p_prompt_hash, 'refused',
      'the ai budget is exhausted', coalesce(p_input_fact_ids, '{}'::text[])
    )
    returning * into v_row;

    return jsonb_build_object(
      'ok', false,
      'reason', 'budget_exhausted',
      'ledgerId', v_row.id,
      'budgetCents', v_settings.ai_budget_cents,
      'spendCents', v_settings.ai_spend_cents
    );
  end if;

  -- The day. Charged in the same transaction as the budget, so a call that is
  -- refused for the day leaves the lifetime budget untouched too.
  v_daily := public.daily_spend_reserve(
    p_owner_id, v_estimate, 0, 0, public.daily_cap_cents()
  );

  if coalesce((v_daily ->> 'ok')::boolean, false) is not true then
    insert into public.ai_ledger (
      owner_id, job_id, purpose, model, cents, prompt_hash, status, error, input_fact_ids
    )
    values (
      p_owner_id, p_job_id, v_purpose, v_model, 0, p_prompt_hash, 'refused',
      'the daily cap is reached', coalesce(p_input_fact_ids, '{}'::text[])
    )
    returning * into v_row;

    return jsonb_build_object(
      'ok', false,
      'reason', 'daily_cap',
      'ledgerId', v_row.id,
      'day', v_daily ->> 'day',
      'dayCents', coalesce((v_daily ->> 'cents')::int, 0),
      'limitCents', public.daily_cap_cents()
    );
  end if;

  insert into public.ai_ledger (
    owner_id, job_id, purpose, model, cents, prompt_hash, status, idempotency_key, input_fact_ids
  )
  values (
    p_owner_id, p_job_id, v_purpose, v_model, v_estimate, p_prompt_hash, 'reserved',
    btrim(p_idempotency_key), coalesce(p_input_fact_ids, '{}'::text[])
  )
  returning * into v_row;

  update public.business_settings
  set ai_spend_cents = ai_spend_cents + v_estimate
  where owner_id = p_owner_id
  returning greatest(0, ai_budget_cents - ai_spend_cents) into v_remaining;

  return jsonb_build_object(
    'ok', true,
    'ledgerId', v_row.id,
    'cents', v_estimate,
    'remainingCents', coalesce(v_remaining, 0),
    'dayCents', coalesce((v_daily ->> 'cents')::int, 0)
  );
end;
$$;

comment on function public.ai_reserve(uuid, uuid, text, text, text, text, integer, text[]) is
  'The only way to spend on a model call. Holds the owner''s settings row, refuses at the kill switch, the lifetime budget or the daily cap, and charges both ledgers before returning. Service role only.';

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
