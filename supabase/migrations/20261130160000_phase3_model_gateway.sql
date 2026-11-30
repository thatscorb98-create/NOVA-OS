-- ============================================================================
-- NOVA OS — Phase 3: server-side model gateway with budget enforcement
--
-- Three facts this migration makes true:
--
--   1. A model call happens only when `business_settings.ai_enabled` is true.
--      The column defaults to false, so a fresh company cannot spend on AI
--      until the owner turns the switch on.
--   2. Cost is reserved before the call and reconciled after it, inside the
--      ledger rather than in the caller. `ai_reserve` refuses when the estimate
--      would cross `ai_budget_cents`, and it charges that estimate immediately,
--      so two concurrent calls cannot both pass on the same remaining budget.
--   3. Every attempt is on the record: model, prompt hash, input fact ids,
--      output, validator result, token counts, latency and attempts. A refused
--      call is a row too, so "we did not call the model" is auditable.
--
-- Nothing here calls a provider. The wire client is
-- `supabase/functions/_shared/llm.ts`, and it goes through these functions.
--
-- Additive only: no column is dropped and no existing row is rewritten. The
-- one backfill is the kill switch, which stays false — a company that had no
-- such column could not have been spending on models through the gateway.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The kill switch
-- ---------------------------------------------------------------------------

alter table public.business_settings
  add column if not exists ai_enabled boolean not null default false;

comment on column public.business_settings.ai_enabled is
  'Owner kill switch for every server-side model call. False means ai_reserve refuses before the provider is contacted.';

-- ---------------------------------------------------------------------------
-- 2. ai_ledger — the columns a reconciled call needs
-- ---------------------------------------------------------------------------

alter table public.ai_ledger
  add column if not exists idempotency_key text,
  add column if not exists input_fact_ids text[] not null default '{}'::text[],
  add column if not exists output jsonb,
  add column if not exists validator text
    check (validator is null or validator in ('pass', 'fail', 'skipped')),
  add column if not exists validator_reason text,
  add column if not exists latency_ms integer
    check (latency_ms is null or latency_ms >= 0),
  add column if not exists attempts integer not null default 1
    check (attempts >= 1);

comment on column public.ai_ledger.idempotency_key is
  'One model call per owner and key. A duplicate reserve returns the first call instead of spending again.';
comment on column public.ai_ledger.input_fact_ids is
  'Fact ids the prompt was allowed to carry. Empty for a purpose that is not fact-driven.';

-- Refused rows deliberately carry no idempotency key: a refused attempt must
-- not block a later retry once the owner turns the switch or raises the budget.
create unique index if not exists ai_ledger_owner_idempotency_idx
  on public.ai_ledger (owner_id, idempotency_key)
  where idempotency_key is not null;

-- ---------------------------------------------------------------------------
-- 3. ai_reserve — the only way to spend
--
-- Returns jsonb so the caller can distinguish a refusal it should report
-- (kill switch, budget) from a duplicate it should treat as already done.
-- ---------------------------------------------------------------------------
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
    'remainingCents', coalesce(v_remaining, 0)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. ai_settle — reconcile the reservation with what actually happened
--
-- `p_validator` is 'pass' or 'fail'. A failed validator still charges: the
-- provider produced tokens, so pretending the call was free would understate
-- the Scoreboard's cost. Validation re-runs are not free either.
--
-- The stored output is capped. A model response is untrusted data whose value
-- is the validator's verdict, not the text, so an oversized response is
-- recorded as a marker rather than bloating the ledger.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 5. ai_fail — a call that never produced a usable response
--
-- The reservation stays charged. A timeout or a connection reset may still
-- have been billed by the provider, and the honest direction to be wrong in is
-- to overstate spend rather than to hand the budget back and let it be spent
-- twice. The row keeps the error so the cause is visible on the Scoreboard.
-- ---------------------------------------------------------------------------
create or replace function public.ai_fail(
  p_ledger_id uuid,
  p_error text
)
returns public.ai_ledger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.ai_ledger;
begin
  if not public.is_service_request() then
    raise exception 'model calls are failed by the worker only';
  end if;

  update public.ai_ledger
  set status = 'failed',
      settled_at = now(),
      error = left(coalesce(nullif(btrim(p_error), ''), 'model call failed'), 400)
  where id = p_ledger_id
    and status = 'reserved'
  returning * into v_row;

  if v_row.id is null then
    raise exception 'only a reserved model call can be failed';
  end if;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. ai_gateway_state — what the app and the owner read
--
-- Owner-scoped: an app session sees only its own company. The worker may ask
-- for any owner by id. Recent calls are a window, not a history.
-- ---------------------------------------------------------------------------
create or replace function public.ai_gateway_state(p_owner_id uuid default null)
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
    'aiEnabled', v_settings.ai_enabled,
    'budgetCents', v_settings.ai_budget_cents,
    'spendCents', v_settings.ai_spend_cents,
    'remainingCents', greatest(0, v_settings.ai_budget_cents - v_settings.ai_spend_cents),
    'recent', coalesce((
      select jsonb_agg(row_to_json(entry)::jsonb order by entry.created_at desc)
      from (
        select id, purpose, model, cents, status, validator, tokens_in, tokens_out,
               attempts, error, created_at
        from public.ai_ledger
        where owner_id = v_owner
        order by created_at desc
        limit 10
      ) entry
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------------
revoke all on function public.ai_reserve(uuid, uuid, text, text, text, text, integer, text[])
  from public, anon, authenticated;
grant execute on function public.ai_reserve(uuid, uuid, text, text, text, text, integer, text[])
  to service_role;

revoke all on function public.ai_settle(uuid, integer, integer, integer, jsonb, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.ai_settle(uuid, integer, integer, integer, jsonb, text, text, integer, integer)
  to service_role;

revoke all on function public.ai_fail(uuid, text)
  from public, anon, authenticated;
grant execute on function public.ai_fail(uuid, text)
  to service_role;

revoke all on function public.ai_gateway_state(uuid)
  from public, anon;
grant execute on function public.ai_gateway_state(uuid)
  to authenticated, service_role;
