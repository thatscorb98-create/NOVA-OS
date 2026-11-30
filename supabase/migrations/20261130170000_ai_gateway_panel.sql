-- ---------------------------------------------------------------------------
-- Phase 3b — the owner's AI switch, from the app instead of SQL.
--
-- `set_ai_gateway` is the only way the app changes `ai_enabled` and
-- `ai_budget_cents`. It repeats the guards `ai_reserve` applies: a budget of
-- zero cannot be combined with the switch being on, the budget cannot be cut
-- below money already spent, and the ceiling is 100000 cents (1000 currency
-- units). Nothing here can cause a charge: the gateway still refuses every call
-- while `ai_enabled` is false or the remaining budget is below the estimate.
--
-- Reads go through the existing `ai_gateway_state`, so the panel and the worker
-- see exactly the same numbers.
-- ---------------------------------------------------------------------------

create or replace function public.set_ai_gateway(
  p_enabled boolean default null,
  p_budget_cents integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_settings public.business_settings;
  v_enabled boolean;
  v_budget integer;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  select * into v_settings
  from public.business_settings
  where owner_id = v_owner;

  if v_settings.owner_id is null then
    raise exception 'no business settings exist for this owner yet';
  end if;

  v_enabled := coalesce(p_enabled, v_settings.ai_enabled);
  v_budget := coalesce(p_budget_cents, v_settings.ai_budget_cents, 0);

  if v_budget < 0 or v_budget > 100000 then
    raise exception 'the AI budget must be between 0 and 100000 cents';
  end if;

  if v_enabled and v_budget = 0 then
    raise exception 'a budget of zero refuses every call; set a budget above zero before switching the gateway on';
  end if;

  if v_budget < v_settings.ai_spend_cents then
    raise exception 'the budget cannot be set below the % cents already spent', v_settings.ai_spend_cents;
  end if;

  update public.business_settings
  set ai_enabled = v_enabled,
      ai_budget_cents = v_budget
  where owner_id = v_owner;

  return public.ai_gateway_state(v_owner);
end;
$$;

revoke all on function public.set_ai_gateway(boolean, integer)
  from public, anon;
grant execute on function public.set_ai_gateway(boolean, integer)
  to authenticated, service_role;
