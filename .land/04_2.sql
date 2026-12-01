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

