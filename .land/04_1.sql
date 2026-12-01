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

