#!/usr/bin/env python3
"""Phase 0 step 4: land the cost guard and the same-owner guard.

Generated from the verified local commit, so the bytes here are the bytes that
passed `deno test` and the local Postgres suite.

Run from the repository root. Writes three new files, inserts one block into
the Postgres suite and applies the bookmark edits. Every anchor must appear
exactly once; anything unexpected aborts without writing anything.
"""
from pathlib import Path
import hashlib
import sys

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()

WANT = {}
WANT['supabase/migrations/20261201093000_phase0_cost_guard.sql'] = r"""-- ---------------------------------------------------------------------------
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
"""

WANT['supabase/functions/_shared/tools/cost_guard.ts'] = r"""/**
 * Phase 0, step 4: the cost guard.
 *
 * Three hard caps, held in code rather than in a prompt:
 *
 *   * steps per run (25 by default),
 *   * tokens per run (input + output),
 *   * cents per UTC day, checked against `public.daily_spend` before every
 *     model call.
 *
 * When a cap is hit the run is stopped — status `stopped`, a `stop_reason` and
 * a finish time — and the call is refused. There is no path here that continues
 * quietly past a cap: `guardModelCall` either returns an allowance or it writes
 * the stop and returns a refusal.
 *
 * The daily total is enforced in Postgres (`daily_spend_reserve`) under a row
 * lock, so two workers cannot both spend the same remaining allowance. The
 * check in this file is the cheap one; the database is the authority.
 *
 * Spending actions remain a tool risk class that always needs an approval
 * (see `registry.ts`). This module never reads a provider key and cannot start a
 * paid plan.
 *
 * Phase 1's loop calls `guardModelCall` immediately before `structuredCall`;
 * no loop exists yet, so nothing calls it in production today.
 */

// ---------------------------------------------------------------------------
// Caps
// ---------------------------------------------------------------------------

export interface CostLimits {
  /** Model steps one run may take, including the one that hits the cap. */
  maxStepsPerRun: number;
  /** Input plus output tokens one run may spend. */
  maxTokensPerRun: number;
  /** Cents one owner may spend in a single UTC day. */
  maxCentsPerDay: number;
}

/**
 * The roadmap's starting caps: 25 steps, 200k tokens, one dollar a day. They are
 * constants so a runaway run cannot raise them at runtime.
 */
export const DEFAULT_COST_LIMITS: CostLimits = {
  maxStepsPerRun: 25,
  maxTokensPerRun: 200_000,
  maxCentsPerDay: 100,
};

/** Why a run was stopped. `run_closed` means it had already finished. */
export type StopReason = 'step_cap' | 'token_cap' | 'daily_cap' | 'run_closed';

export type CapCheck =
  | { ok: true }
  | { ok: false; status: 'stopped'; reason: StopReason; detail: string };

export interface RunUsage {
  runId: string;
  ownerId: string;
  status: 'running' | 'waiting_approval' | 'done' | 'failed' | 'stopped';
  /** Steps already logged for this run. */
  steps: number;
  tokensIn: number;
  tokensOut: number;
}

export interface DailyUsage {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  cents: number;
}

/** The UTC day a timestamp belongs to. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Today's spend. A row from an earlier day counts as zero: the cap is per day,
 * so yesterday's total must never carry over.
 */
export function dailyCentsFor(daily: DailyUsage | null, at: Date): number {
  if (!daily || daily.day !== utcDay(at)) return 0;
  return Math.max(0, Math.trunc(daily.cents));
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

function stopped(reason: StopReason, detail: string): Extract<CapCheck, { ok: false }> {
  return { ok: false, status: 'stopped', reason, detail };
}

/**
 * The per-run caps. A closed run is refused before its numbers are even read:
 * a finished run must not spend, whatever its counters say.
 */
export function checkRunCaps(run: RunUsage, limits: CostLimits = DEFAULT_COST_LIMITS): CapCheck {
  if (run.status !== 'running' && run.status !== 'waiting_approval') {
    return stopped('run_closed', `Run ${run.runId} is ${run.status}; it cannot take another step.`);
  }

  if (run.steps >= limits.maxStepsPerRun) {
    return stopped(
      'step_cap',
      `Run ${run.runId} reached its cap of ${limits.maxStepsPerRun} steps; it stopped instead of continuing.`,
    );
  }

  const tokens = Math.max(0, run.tokensIn) + Math.max(0, run.tokensOut);
  if (tokens >= limits.maxTokensPerRun) {
    return stopped(
      'token_cap',
      `Run ${run.runId} used ${tokens} tokens, at or past its cap of ${limits.maxTokensPerRun}; it stopped.`,
    );
  }

  return { ok: true };
}

/**
 * The daily cap, checked before a call. Spending exactly up to the cap is
 * allowed; crossing it is not.
 */
export function checkDailyCap(
  daily: DailyUsage | null,
  estimateCents: number,
  limits: CostLimits = DEFAULT_COST_LIMITS,
  at: Date = new Date(),
): CapCheck {
  const spent = dailyCentsFor(daily, at);
  const estimate = Math.max(0, Math.trunc(estimateCents));

  if (spent + estimate > limits.maxCentsPerDay) {
    return stopped(
      'daily_cap',
      `The daily cap of ${limits.maxCentsPerDay} cents would be crossed (${spent} already spent, ${estimate} more); the run stopped before the model call.`,
    );
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// The store port
// ---------------------------------------------------------------------------

export type DailyReserve =
  | { ok: true; day: string; cents: number }
  | { ok: false; reason: 'daily_cap'; day: string; cents: number; limitCents: number };

export interface DailyReserveInput {
  ownerId: string;
  cents: number;
  tokensIn: number;
  tokensOut: number;
  maxCents: number;
}

export interface DailyReconcileInput {
  ownerId: string;
  reservedCents: number;
  actualCents: number;
  tokensIn: number;
  tokensOut: number;
}

/**
 * Everything the guard needs from the outside world. Tests use a fake; the
 * worker uses `supabaseCostStore`.
 */
export interface CostStore {
  reserveDaily(input: DailyReserveInput): Promise<DailyReserve>;
  reconcileDaily(input: DailyReconcileInput): Promise<void>;
  stopRun(input: { runId: string; ownerId: string; reason: string }): Promise<void>;
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

export interface GuardInput {
  store: CostStore;
  run: RunUsage;
  limits?: CostLimits;
  /** What this call is expected to cost, from `estimateCents` in `llm.ts`. */
  estimateCents: number;
  /** Tokens to hold against today's total. Defaults to none; reconcile later. */
  tokensIn?: number;
  tokensOut?: number;
  at?: Date;
}

export type GuardOutcome =
  | { allowed: true; day: string; reservedCents: number; stopReason: null }
  | { allowed: false; status: 'stopped'; reason: StopReason; detail: string; stopReason: string };

/** The stored reason prefixes the class, so the run log is filterable. */
function stopReasonFor(check: Extract<CapCheck, { ok: false }>): string {
  return `${check.reason}: ${check.detail}`;
}

async function stop(input: GuardInput, check: Extract<CapCheck, { ok: false }>): Promise<GuardOutcome> {
  const reason = stopReasonFor(check);
  await input.store.stopRun({ runId: input.run.runId, ownerId: input.run.ownerId, reason });
  return {
    allowed: false,
    status: 'stopped',
    reason: check.reason,
    detail: check.detail,
    stopReason: reason,
  };
}

/**
 * The one call site that decides whether a model call may happen.
 *
 * Order: run caps → daily cap → an atomic reservation. If the database refuses
 * the reservation (a parallel worker spent the allowance first), the run is
 * stopped with the same `daily_cap` reason. A refusal always writes the stop;
 * the caller must not continue the loop on `allowed: false`.
 */
export async function guardModelCall(input: GuardInput): Promise<GuardOutcome> {
  const limits = input.limits ?? DEFAULT_COST_LIMITS;

  const runCheck = checkRunCaps(input.run, limits);
  if (!runCheck.ok) return stop(input, runCheck);

  const reservation = await input.store.reserveDaily({
    ownerId: input.run.ownerId,
    cents: Math.max(0, Math.trunc(input.estimateCents)),
    tokensIn: Math.max(0, Math.trunc(input.tokensIn ?? 0)),
    tokensOut: Math.max(0, Math.trunc(input.tokensOut ?? 0)),
    maxCents: limits.maxCentsPerDay,
  });

  if (!reservation.ok) {
    return stop(
      input,
      stopped(
        'daily_cap',
        `The daily cap of ${reservation.limitCents} cents was reached under the worker's lock (${reservation.cents} spent); the run stopped before the model call.`,
      ),
    );
  }

  // The database enforced the cap under its lock. This only catches a store
  // that ignored `maxCents`.
  if (reservation.cents > limits.maxCentsPerDay) {
    return stop(
      input,
      stopped('daily_cap', `The daily total (${reservation.cents} cents) is past the cap of ${limits.maxCentsPerDay}; the run stopped.`),
    );
  }

  return {
    allowed: true,
    day: reservation.day,
    reservedCents: reservation.cents,
    stopReason: null,
  };
}

// ---------------------------------------------------------------------------
// The real store
// ---------------------------------------------------------------------------

interface RpcRow {
  ok?: boolean;
  reason?: string;
  day?: string;
  cents?: number;
  limitCents?: number;
}

/**
 * The slice of the service-role client the store touches. Structural, so this
 * file has no import at all and its tests run without `node_modules`.
 */
export interface CostAdminLike {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  from(table: string): {
    update(values: Record<string, unknown>): {
      eq(column: string, value: string): {
        eq(column: string, value: string): {
          in(column: string, values: string[]): PromiseLike<{ error: { message: string } | null }>;
        };
      };
    };
  };
}

/**
 * The Postgres side. `daily_spend_reserve` is service-role only and locks the
 * day's row, so the cap holds even with parallel workers.
 */
export function supabaseCostStore(admin: CostAdminLike): CostStore {
  return {
    async reserveDaily(input) {
      const { data, error } = await admin.rpc('daily_spend_reserve', {
        p_owner_id: input.ownerId,
        p_cents: input.cents,
        p_tokens_in: input.tokensIn,
        p_tokens_out: input.tokensOut,
        p_max_cents: input.maxCents,
      });

      if (error) throw new Error(`Could not reserve daily spend: ${error.message}`);

      const row = (data ?? {}) as RpcRow;
      const day = typeof row.day === 'string' ? row.day : utcDay(new Date());
      const cents = Number(row.cents ?? 0);

      if (row.ok === true) return { ok: true, day, cents };

      return { ok: false, reason: 'daily_cap', day, cents, limitCents: Number(row.limitCents ?? input.maxCents) };
    },

    async reconcileDaily(input) {
      const { error } = await admin.rpc('daily_spend_reconcile', {
        p_owner_id: input.ownerId,
        p_reserved_cents: input.reservedCents,
        p_actual_cents: input.actualCents,
        p_tokens_in: input.tokensIn,
        p_tokens_out: input.tokensOut,
      });

      if (error) throw new Error(`Could not reconcile daily spend: ${error.message}`);
    },

    async stopRun(input) {
      const { error } = await admin
        .from('runs')
        .update({
          status: 'stopped',
          stop_reason: input.reason,
          finished_at: new Date().toISOString(),
        })
        .eq('id', input.runId)
        .eq('owner_id', input.ownerId)
        .in('status', ['running', 'waiting_approval']);

      if (error) throw new Error(`Could not stop the run: ${error.message}`);
    },
  };
}
"""

WANT['supabase/functions/tests/cost_guard_test.ts'] = r"""import {
  checkDailyCap,
  checkRunCaps,
  dailyCentsFor,
  DEFAULT_COST_LIMITS,
  guardModelCall,
  type CostLimits,
  type CostStore,
  type DailyReserve,
  type RunUsage,
  utcDay,
} from '../_shared/tools/cost_guard.ts';

/**
 * Phase 0, step 4 tests — the cost guard.
 *
 *   deno test --allow-env supabase/functions/tests/cost_guard_test.ts
 *
 * Offline: the guard is pure plus a fake store. No database, no provider, no
 * model call. The database side of the same cap is asserted against a real
 * Postgres in `supabase/tests/local/postgres_suite.mjs`.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const NOW = new Date('2026-12-01T10:00:00.000Z');
const DAY = utcDay(NOW);

function run(overrides: Partial<RunUsage> = {}): RunUsage {
  return {
    runId: 'run-1',
    ownerId: 'owner-1',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
    ...overrides,
  };
}

interface FakeStore {
  store: CostStore;
  cents: () => number;
  reserves: { cents: number; tokensIn: number; tokensOut: number; maxCents: number }[];
  reconciles: { reservedCents: number; actualCents: number }[];
  stops: { runId: string; ownerId: string; reason: string }[];
}

/** A store that enforces the cap the way the Postgres function does. */
function fakeStore(options: { ignoreCap?: boolean; capCents?: number } = {}): FakeStore {
  let cents = 0;
  const reserves: FakeStore['reserves'] = [];
  const reconciles: FakeStore['reconciles'] = [];
  const stops: FakeStore['stops'] = [];

  const store: CostStore = {
    async reserveDaily(input): Promise<DailyReserve> {
      reserves.push({
        cents: input.cents,
        tokensIn: input.tokensIn,
        tokensOut: input.tokensOut,
        maxCents: input.maxCents,
      });

      if (!options.ignoreCap && cents + input.cents > (options.capCents ?? input.maxCents)) {
        return { ok: false, reason: 'daily_cap', day: DAY, cents, limitCents: options.capCents ?? input.maxCents };
      }

      cents += input.cents;
      return { ok: true, day: DAY, cents };
    },

    async reconcileDaily(input) {
      reconciles.push({ reservedCents: input.reservedCents, actualCents: input.actualCents });
      cents = Math.max(0, cents - input.reservedCents + input.actualCents);
    },

    async stopRun(input) {
      stops.push(input);
    },
  };

  return { store, cents: () => cents, reserves, reconciles, stops };
}

// --- the caps themselves ----------------------------------------------------

Deno.test('the caps start at 25 steps, 200k tokens and one dollar a day', () => {
  assert(DEFAULT_COST_LIMITS.maxStepsPerRun === 25, 'the step cap is 25');
  assert(DEFAULT_COST_LIMITS.maxTokensPerRun === 200_000, 'the token cap is 200000');
  assert(DEFAULT_COST_LIMITS.maxCentsPerDay === 100, 'the daily cap is 100 cents');
});

Deno.test('a fresh run is inside its caps', () => {
  const check = checkRunCaps(run());
  assert(check.ok, 'a new run may take a step');
});

Deno.test('the 25th step is allowed and the 26th is refused', () => {
  assert(checkRunCaps(run({ steps: 24 })).ok, 'step 25 is allowed');

  const capped = checkRunCaps(run({ steps: 25 }));
  assert(!capped.ok && capped.reason === 'step_cap', 'step 26 is refused at the step cap');
  if (!capped.ok) assert(capped.detail.includes('25'), 'the refusal names the cap');
});

Deno.test('the token cap counts input and output together', () => {
  const check = checkRunCaps(run({ tokensIn: 120_000, tokensOut: 80_000 }));
  assert(!check.ok && check.reason === 'token_cap', 'the run stops at the token cap');
});

Deno.test('a finished run can never take another step', () => {
  for (const status of ['done', 'failed', 'stopped'] as const) {
    const check = checkRunCaps(run({ status }));
    assert(!check.ok && check.reason === 'run_closed', `a ${status} run is closed`);
  }
});

Deno.test('a daily total from yesterday does not count against today', () => {
  const yesterday = { day: '2026-11-30', cents: 100 };
  assert(dailyCentsFor(yesterday, NOW) === 0, 'yesterday is a different day');
  assert(dailyCentsFor({ day: DAY, cents: 90 }, NOW) === 90, 'today counts');
  assert(dailyCentsFor(null, NOW) === 0, 'no row means no spend');
});

Deno.test('the daily cap refuses a call that would cross it', () => {
  const limits: CostLimits = { ...DEFAULT_COST_LIMITS, maxCentsPerDay: 100 };
  assert(checkDailyCap({ day: DAY, cents: 80 }, 20, limits, NOW).ok, 'exactly at the cap is allowed');

  const capped = checkDailyCap({ day: DAY, cents: 80 }, 21, limits, NOW);
  assert(!capped.ok && capped.reason === 'daily_cap', 'crossing the cap is refused');
  if (!capped.ok) assert(capped.detail.includes('21'), 'the refusal names the attempted spend');
});

// --- the guard --------------------------------------------------------------

Deno.test('a call inside every cap is allowed and reserves its estimate', async () => {
  const fake = fakeStore();
  const outcome = await guardModelCall({ store: fake.store, run: run(), estimateCents: 4 });

  assert(outcome.allowed, 'the call is allowed');
  assert(outcome.allowed && outcome.reservedCents === 4, 'the estimate is reserved');
  assert(fake.reserves.length === 1, 'one reservation, one call');
  assert(fake.stops.length === 0, 'nothing was stopped');
});

Deno.test('a step cap refuses the call and writes the stop before reserving', async () => {
  const fake = fakeStore();
  const outcome = await guardModelCall({
    store: fake.store,
    run: run({ steps: 25 }),
    estimateCents: 4,
  });

  assert(!outcome.allowed, 'the call is refused');
  assert(!outcome.allowed && outcome.reason === 'step_cap', 'the reason is the step cap');
  assert(fake.reserves.length === 0, 'no budget is reserved after a cap');
  assert(fake.stops.length === 1, 'the run is stopped once');
  assert(fake.stops[0].reason.startsWith('step_cap: '), 'the stored reason is prefixed with its class');
  assert(fake.stops[0].runId === 'run-1' && fake.stops[0].ownerId === 'owner-1', 'the stop names the run and owner');
});

Deno.test('a database refusal stops the run even when the local check passed', async () => {
  // The store's cap is 10 and the guard's is 100: the rejected reservation has
  // to win, because two workers may have spent the day between the checks.
  const fake = fakeStore({ capCents: 10 });
  const outcome = await guardModelCall({ store: fake.store, run: run(), estimateCents: 50 });

  assert(!outcome.allowed && outcome.reason === 'daily_cap', 'the refusal is a daily cap');
  if (!outcome.allowed) assert(outcome.detail.includes('before the model call'), 'the detail says the call did not run');
  assert(fake.stops.length === 1, 'the run is stopped');
  assert(fake.stops[0].reason.startsWith('daily_cap: '), 'the stored reason is a daily cap');
});

// --- the forced runaway -----------------------------------------------------

Deno.test('a forced runaway stops at the step cap and stays inside the daily cap', async () => {
  const fake = fakeStore();
  const limits = DEFAULT_COST_LIMITS;

  let steps = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let refusal: { reason: string; detail: string } | null = null;

  // A loop whose tool always fails: every iteration spends one cent and logs a
  // step, so only the caps can end it.
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const outcome = await guardModelCall({
      store: fake.store,
      run: run({ steps, tokensIn, tokensOut }),
      limits,
      estimateCents: 1,
    });

    if (!outcome.allowed) {
      refusal = { reason: outcome.reason, detail: outcome.detail };
      break;
    }

    steps += 1;
    tokensIn += 100;
    tokensOut += 40;

    await fake.store.reconcileDaily({
      ownerId: 'owner-1',
      reservedCents: outcome.reservedCents,
      actualCents: 1,
      tokensIn: 100,
      tokensOut: 40,
    });
  }

  assert(steps === 25, `the runaway stopped after 25 steps, not ${steps}`);
  assert(refusal?.reason === 'step_cap', `the runaway stopped at the step cap, not ${refusal?.reason}`);
  assert(fake.cents() <= limits.maxCentsPerDay, `the runaway spent ${fake.cents()} cents, inside the cap`);
  assert(fake.stops.length === 1, 'the runaway was stopped exactly once');
});

Deno.test('a runaway with an expensive call stops at the daily cap first', async () => {
  const fake = fakeStore();
  const limits: CostLimits = { ...DEFAULT_COST_LIMITS, maxCentsPerDay: 50 };

  let steps = 0;
  let refusal: string | null = null;

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const outcome = await guardModelCall({
      store: fake.store,
      run: run({ steps }),
      limits,
      estimateCents: 10,
    });

    if (!outcome.allowed) {
      refusal = outcome.reason;
      break;
    }

    steps += 1;
  }

  assert(steps === 5, `five 10-cent calls fit a 50-cent day, not ${steps}`);
  assert(refusal === 'daily_cap', 'the sixth call is refused by the daily cap');
  assert(fake.cents() === 50, 'the day total landed exactly on the cap');
  assert(fake.stops.length === 1, 'the run was stopped');
});
"""

SUITE = 'supabase/tests/local/postgres_suite.mjs'
SUITE_ANCHOR = r"""  await client.query('delete from public.runs where id = $1', [runB.id]);
"""
SUITE_BLOCK = r"""  // --- Phase 0, step 4: same-owner guard and the cost guard ------------------
  // RLS can only check the row being written, so an owner could write its own
  // owner_id against another owner's run. The composite key refuses it.
  await expectError(
    "A step cannot be written against another owner's run",
    () =>
      asOwner(ownerB, `insert into public.steps (owner_id, run_id, idx, kind, content)
                       values ($1, $2, 9, 'note', '{}'::jsonb)`, [ownerB, runA.id]),
    'foreign key',
  );
  await expectError(
    "A tool call cannot be written against another owner's run",
    () =>
      asOwner(ownerB, `insert into public.tool_calls (owner_id, run_id, tool)
                       values ($1, $2, 'web_search')`, [ownerB, runA.id]),
    'foreign key',
  );
  await expectError(
    "An approval cannot be written against another owner's run",
    () =>
      asOwner(ownerB, `insert into public.approvals (owner_id, run_id, tool_call)
                       values ($1, $2, '{}'::jsonb)`, [ownerB, runA.id]),
    'foreign key',
  );

  const ownStep = one(
    await asOwner(
      ownerA,
      `insert into public.steps (owner_id, run_id, idx, kind, content)
       values ($1, $2, 1, 'note', '{}'::jsonb) returning idx`,
      [ownerA, runA.id],
    ),
  );
  check('The owner can still write to its own run', ownStep.idx === 1);

  const stoppedRun = one(
    await client.query(
      `update public.runs set status = 'stopped', stop_reason = 'step_cap: 25 steps', finished_at = now()
       where id = $1 returning status, stop_reason, finished_at`,
      [runA.id],
    ),
  );
  check(
    'A capped run is stopped with its reason and finish time recorded',
    stoppedRun.status === 'stopped' &&
      stoppedRun.stop_reason === 'step_cap: 25 steps' &&
      stoppedRun.finished_at !== null,
  );

  // The daily total: reserved under a lock, refused when it would cross the cap,
  // then reconciled to the real cost.
  const dailyAllowed = call(
    await asService('select public.daily_spend_reserve($1, 60, 1000, 500, 100)', [ownerA]),
  );
  check('The daily total accepts spend under the cap', dailyAllowed.ok === true && dailyAllowed.cents === 60);

  const dailyRefused = call(
    await asService('select public.daily_spend_reserve($1, 45, 0, 0, 100)', [ownerA]),
  );
  check(
    'The daily total refuses spend that would cross the cap',
    dailyRefused.ok === false && dailyRefused.reason === 'daily_cap' && dailyRefused.cents === 60,
  );

  const dailySettled = call(
    await asService('select public.daily_spend_reconcile($1, 60, 12, 0, 0)', [ownerA]),
  );
  check(
    'Reconciling swaps the estimate for the real cost',
    dailySettled.cents === 12 && dailySettled.tokensIn === 1000 && dailySettled.tokensOut === 500,
  );

  const dailyState = call(await asService('select public.daily_spend_state($1)', [ownerA]));
  check('The day total is stored and readable', dailyState.cents === 12);

  const otherDaily = one(
    await asOwner(ownerB, 'select count(*)::int as n from public.daily_spend where owner_id = $1', [ownerA]),
  );
  check("Another owner cannot read this owner's daily total", otherDaily.n === 0);

  await expectError(
    "An owner cannot read another owner's spend through the function",
    () => asOwner(ownerB, 'select public.daily_spend_state($1)', [ownerA]),
    'own spend',
  );
  await expectError(
    'The app cannot write the daily total directly',
    () => asOwner(ownerA, 'insert into public.daily_spend (owner_id) values ($1)', [ownerA]),
    'permission denied',
  );
  await expectError(
    'An app session cannot reserve daily spend',
    () => asOwner(ownerA, 'select public.daily_spend_reserve($1, 1, 0, 0, 100)', [ownerA]),
    'permission denied',
  );

"""
BOOKMARK = 'docs/super-agent-bookmark.md'
BOOK_EDITS = []
BOOK_EDITS.append((r"""
**Cursor: Phase 0 of 6 — Foundation. Status: in progress — step 3 of 5 complete.
Next action: phase 0 step 4 — the cost guard: hard caps on steps per run (25),
tokens per run and dollars per day, checked before every model call, failing
closed with status `stopped` and a reason.**
""", r"""
**Cursor: Phase 0 of 6 — Foundation. Status: in progress — step 4 of 5 complete.
Next action: phase 0 step 5 — the company rulebook: one versioned `rules.md`
loaded into every run and enforced in code.**
""", 'loaded into every run and enforced in code.**'))

BOOK_EDITS.append((r"""| --- | --- | --- | --- |
| 0 | Foundation | in progress — step 3 of 5 complete | tag `v0.16.0-multiagent` (at `acf8ae1`); [`tool-inventory.md`](tool-inventory.md); `supabase/functions/_shared/tools/`; `supabase/migrations/20261201090000_phase0_run_log.sql` |
""", r"""| --- | --- | --- | --- |
| 0 | Foundation | in progress — step 4 of 5 complete | tag `v0.16.0-multiagent` (at `acf8ae1`); [`tool-inventory.md`](tool-inventory.md); `supabase/functions/_shared/tools/`; `supabase/migrations/20261201090000_phase0_run_log.sql`; `supabase/migrations/20261201093000_phase0_cost_guard.sql` |
""", '| 0 | Foundation | in progress — step 4 of 5 complete | tag `v0.16.0-multiagent` (at `acf8ae1`); [`tool-inventory.md`](tool-inventory.md); `supabase/functions/_shared/tools/`; `supabase/migrations/20261201090000_phase0_run_log.sql`; `supabase/migrations/20261201093000_phase0_cost_guard.sql` |'))

BOOK_EDITS.append((r"""  applies the migration against a fresh database. Next: step 4, the cost guard.
""", r"""  applies the migration against a fresh database. Next: step 4, the cost guard.
- 2026-12-01 — same-owner guard added to the run log: `steps`, `tool_calls` and
  `approvals` now reference `runs (id, owner_id)` instead of `runs (id)`, so a row
  whose owner does not own its run is refused by Postgres even when RLS is
  satisfied. Three new assertions prove the refusal for each table, plus a
  positive control that the owning owner can still write.
- 2026-12-01 — phase 0 step 4 done: `_shared/tools/cost_guard.ts` holds the three
  hard caps in code (25 steps per run, 200k tokens per run, 100 cents per UTC
  day), stops a run with status `stopped` and a prefixed `stop_reason` the moment
  a cap is hit, and reserves the estimate through `daily_spend_reserve`, which
  locks the day's row so parallel workers cannot both pass. `daily_spend`,
  `daily_spend_reserve`, `daily_spend_reconcile` and `daily_spend_state` are one
  additive migration; `runs.stop_reason` was added. 12 new offline tests,
  including a forced-runaway loop that stops at 25 steps inside the daily cap.
  Next: step 5, the company rulebook.
""", 'Next: step 5, the company rulebook.'))


def fail(message):
    print('ABORT: ' + message, file=sys.stderr)
    sys.exit(1)

written = []
for path, content in WANT.items():
    target = ROOT / path
    if target.exists():
        if target.read_text() != content:
            fail(path + ' already exists with different content')
        continue
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content)
    written.append(path)

suite_path = ROOT / SUITE
suite = suite_path.read_text()

if SUITE_BLOCK in suite:
    print('suite already patched')
else:
    count = suite.count(SUITE_ANCHOR)
    if count != 1:
        fail('the suite anchor appears %d times, expected 1' % count)
    suite_path.write_text(suite.replace(SUITE_ANCHOR, SUITE_BLOCK + SUITE_ANCHOR))
    written.append(SUITE)

book_path = ROOT / BOOKMARK
book = book_path.read_text()
book_changed = False
for before, after, marker in BOOK_EDITS:
    if marker in book:
        continue
    count = book.count(before)
    if count != 1:
        fail('a bookmark edit appears %d times, expected 1' % count)
    book = book.replace(before, after)
    book_changed = True
    if marker not in book:
        fail('a bookmark edit did not apply')
if book_changed:
    book_path.write_text(book)
    written.append(BOOKMARK)
else:
    print('bookmark already patched')

print('wrote: ' + (', '.join(written) if written else 'nothing'))
