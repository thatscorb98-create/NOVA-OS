/**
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
