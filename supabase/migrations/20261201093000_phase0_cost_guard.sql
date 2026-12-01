-- ---------------------------------------------------------------------------
-- Phase 0, step 4 — the cost guard, plus the same-owner guard on the run log
--
-- Two things, both additive to what step 3 created:
--
--   1. Same-owner guard. Step 3 gave every run table an `owner_id` and an RLS
--      policy, but RLS only checks the row being written: nothing stopped a
--      client from writing ITS OWN owner_id against ANOTHER owner's run_id.
--      The fix is declarative and holds for every writer, including the
--      service role that bypasses RLS: a composite foreign key
--      (run_id, owner_id) -> runs (id, owner_id). A step, tool call or
--      approval whose owner does not own its run is now refused by Postgres.
--
--   2. Cost guard storage. `daily_spend` holds one row per owner per UTC day,
--      and `daily_spend_reserve` is the only way to add to it: it locks the
--      day's row and refuses a spend that would cross the cap, so two workers
--      cannot both pass on the same remaining allowance. The caps themselves
--      (steps per run, tokens per run, dollars per day) live in code, in
--      `supabase/functions/_shared/tools/cost_guard.ts`.
--
-- `runs.stop_reason` records WHY a run stopped, so a capped run is never a
-- silent status change.
--
-- Nothing existing is dropped except the three single-column foreign keys that
-- the composite keys replace; no row is rewritten or backfilled.
-- ---------------------------------------------------------------------------

-- 1. Why a run stopped -------------------------------------------------------
alter table public.runs
  add column if not exists stop_reason text;

comment on column public.runs.stop_reason is
  'Why the run reached stopped (a cap, the kill switch, an owner action). Null unless the run was stopped deliberately.';

-- 2. Same-owner guard --------------------------------------------------------
-- The parent side of the composite key. `id` is already unique; this adds the
-- pair Postgres needs to reference.
alter table public.runs
  drop constraint if exists runs_id_owner_unique;
alter table public.runs
  add constraint runs_id_owner_unique unique (id, owner_id);

alter table public.steps
  drop constraint if exists steps_run_id_fkey;
alter table public.steps
  drop constraint if exists steps_run_owner_fkey;
alter table public.steps
  add constraint steps_run_owner_fkey
  foreign key (run_id, owner_id) references public.runs (id, owner_id)
  on delete cascade;

alter table public.tool_calls
  drop constraint if exists tool_calls_run_id_fkey;
alter table public.tool_calls
  drop constraint if exists tool_calls_run_owner_fkey;
alter table public.tool_calls
  add constraint tool_calls_run_owner_fkey
  foreign key (run_id, owner_id) references public.runs (id, owner_id)
  on delete cascade;

alter table public.approvals
  drop constraint if exists approvals_run_id_fkey;
alter table public.approvals
  drop constraint if exists approvals_run_owner_fkey;
alter table public.approvals
  add constraint approvals_run_owner_fkey
  foreign key (run_id, owner_id) references public.runs (id, owner_id)
  on delete cascade;

comment on constraint steps_run_owner_fkey on public.steps is
  'A step belongs to a run owned by the same owner. Enforced here rather than in RLS, so the service role cannot cross owners either.';
comment on constraint tool_calls_run_owner_fkey on public.tool_calls is
  'A tool call belongs to a run owned by the same owner.';
comment on constraint approvals_run_owner_fkey on public.approvals is
  'An approval belongs to a run owned by the same owner.';

-- 3. The daily total ---------------------------------------------------------
create table if not exists public.daily_spend (
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null default ((now() at time zone 'utc')::date),
  cents int not null default 0 constraint daily_spend_cents_check check (cents >= 0),
  tokens_in bigint not null default 0 constraint daily_spend_tokens_in_check check (tokens_in >= 0),
  tokens_out bigint not null default 0 constraint daily_spend_tokens_out_check check (tokens_out >= 0),
  updated_at timestamptz not null default now(),
  primary key (owner_id, day)
);

comment on table public.daily_spend is
  'The running total of model spend per owner per UTC day. Written only by daily_spend_reserve and daily_spend_reconcile; the cost guard reads it before every model call.';

alter table public.daily_spend enable row level security;

drop policy if exists daily_spend_select on public.daily_spend;
create policy daily_spend_select on public.daily_spend
  for select to authenticated using (owner_id = auth.uid());

-- Read-only from the app: the worker owns the total.
grant select on public.daily_spend to authenticated;

-- 4. daily_spend_reserve — the only way to add to today's total --------------
create or replace function public.daily_spend_reserve(
  p_owner_id uuid,
  p_cents int,
  p_tokens_in bigint default 0,
  p_tokens_out bigint default 0,
  p_max_cents int default 0
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_spent int;
begin
  if auth.role() <> 'service_role' then
    raise exception 'model spend is recorded by the worker only';
  end if;

  if p_owner_id is null then
    raise exception 'a daily spend needs an owner';
  end if;
  if p_cents is null or p_cents < 0 then
    raise exception 'the reserved amount cannot be negative';
  end if;
  if p_max_cents is null or p_max_cents < 0 then
    raise exception 'the daily cap cannot be negative';
  end if;

  -- Make the day's row if it does not exist, then lock it. Two workers
  -- reserving at the same moment simply wait for each other.
  insert into public.daily_spend (owner_id, day) values (p_owner_id, v_day)
  on conflict (owner_id, day) do nothing;

  select cents into v_spent
    from public.daily_spend
   where owner_id = p_owner_id and day = v_day
   for update;

  if v_spent + p_cents > p_max_cents then
    return jsonb_build_object(
      'ok', false,
      'reason', 'daily_cap',
      'day', v_day,
      'cents', v_spent,
      'attemptedCents', p_cents,
      'limitCents', p_max_cents
    );
  end if;

  update public.daily_spend
     set cents = cents + p_cents,
         tokens_in = tokens_in + greatest(0, coalesce(p_tokens_in, 0)),
         tokens_out = tokens_out + greatest(0, coalesce(p_tokens_out, 0)),
         updated_at = now()
   where owner_id = p_owner_id and day = v_day
   returning cents into v_spent;

  return jsonb_build_object(
    'ok', true,
    'day', v_day,
    'cents', v_spent,
    'limitCents', p_max_cents
  );
end;
$$;

comment on function public.daily_spend_reserve(uuid, int, bigint, bigint, int) is
  'Reserves model spend against today''s total under a row lock, refusing anything that would cross p_max_cents. Service role only.';

-- 5. daily_spend_reconcile — swap the estimate for the real cost -------------
create or replace function public.daily_spend_reconcile(
  p_owner_id uuid,
  p_reserved_cents int,
  p_actual_cents int,
  p_tokens_in bigint default 0,
  p_tokens_out bigint default 0
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_reserved int := greatest(0, coalesce(p_reserved_cents, 0));
  v_actual int := greatest(0, coalesce(p_actual_cents, 0));
  v_row public.daily_spend;
begin
  if auth.role() <> 'service_role' then
    raise exception 'model spend is recorded by the worker only';
  end if;

  if p_owner_id is null then
    raise exception 'a daily spend needs an owner';
  end if;

  update public.daily_spend
     set cents = greatest(0, cents - v_reserved + v_actual),
         tokens_in = tokens_in + greatest(0, coalesce(p_tokens_in, 0)),
         tokens_out = tokens_out + greatest(0, coalesce(p_tokens_out, 0)),
         updated_at = now()
   where owner_id = p_owner_id and day = v_day
   returning * into v_row;

  if v_row.owner_id is null then
    insert into public.daily_spend (owner_id, day, cents, tokens_in, tokens_out)
    values (p_owner_id, v_day, v_actual,
            greatest(0, coalesce(p_tokens_in, 0)),
            greatest(0, coalesce(p_tokens_out, 0)))
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'day', v_row.day,
    'cents', v_row.cents,
    'tokensIn', v_row.tokens_in,
    'tokensOut', v_row.tokens_out
  );
end;
$$;

comment on function public.daily_spend_reconcile(uuid, int, int, bigint, bigint) is
  'Replaces a reserved estimate with the call''s real cost and adds its real tokens. Service role only.';

-- 6. daily_spend_state — what the guard and the app read ---------------------
create or replace function public.daily_spend_state(
  p_owner_id uuid default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(p_owner_id, auth.uid());
  v_day date := (now() at time zone 'utc')::date;
  v_row public.daily_spend;
begin
  if v_owner is null then
    raise exception 'a daily spend needs an owner';
  end if;
  if auth.role() <> 'service_role' and v_owner <> auth.uid() then
    raise exception 'an owner may only read its own spend';
  end if;

  select * into v_row
    from public.daily_spend
   where owner_id = v_owner and day = v_day;

  return jsonb_build_object(
    'day', v_day,
    'cents', coalesce(v_row.cents, 0),
    'tokensIn', coalesce(v_row.tokens_in, 0),
    'tokensOut', coalesce(v_row.tokens_out, 0)
  );
end;
$$;

comment on function public.daily_spend_state(uuid) is
  'Today''s spend and tokens for one owner. An owner may read only its own; the service role may read any.';

-- 7. Grants ------------------------------------------------------------------
revoke all on function public.daily_spend_reserve(uuid, int, bigint, bigint, int) from public;
revoke all on function public.daily_spend_reconcile(uuid, int, int, bigint, bigint) from public;
revoke all on function public.daily_spend_state(uuid) from public;

grant execute on function public.daily_spend_reserve(uuid, int, bigint, bigint, int) to service_role;
grant execute on function public.daily_spend_reconcile(uuid, int, int, bigint, bigint) to service_role;
grant execute on function public.daily_spend_state(uuid) to service_role, authenticated;
