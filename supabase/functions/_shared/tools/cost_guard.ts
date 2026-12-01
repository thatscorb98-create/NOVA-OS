/**
 * Phase 0, step 4: the cost guard.
 *
 * Three hard caps, held in code rather than in a prompt:
 *
 *   * steps per run (25 by default),
 *   * tokens per run (input + output),
 *   * cents per UTC day.
 *
 * The daily cap is enforced where every model call already passes: inside
 * `ai_reserve`, under the owner's row lock, which refuses with reason
 * `daily_cap` and writes a `refused` ledger row. `supabase/migrations/
 * 20261201120000_phase0_daily_cap_in_ai_reserve.sql` is that side, and
 * `daily_cap_cents()` there must equal `DEFAULT_COST_LIMITS.maxCentsPerDay`
 * here.
 *
 * This module is the other half: the cheap check the loop makes before it even
 * builds a prompt, and the place a capped run is stopped with a reason. It
 * reads today's total (`daily_spend_state`); it never writes it, so a guard
 * that runs twice cannot charge twice. If the day moves between this check and
 * `ai_reserve`, `ai_reserve` refuses and `structuredCall` returns
 * `reason: 'daily_cap'` — the loop must stop the run on that refusal too.
 *
 * When a cap is hit here the run is stopped — status `stopped`, a
 * `stop_reason` and a finish time — and the call is refused. There is no path
 * here that continues quietly past a cap.
 *
 * Spending actions remain a tool risk class that always needs an approval
 * (see `registry.ts`). This module never reads a provider key and cannot start
 * a paid plan.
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
 * constants so a runaway run cannot raise them at runtime. The daily figure is
 * duplicated in SQL by `daily_cap_cents()`; both are asserted at 100.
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
 *
 * This is the same arithmetic `ai_reserve` performs under its lock. It exists
 * here so a run is stopped with its reason before a prompt is built, not after
 * a ledger refusal.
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

/**
 * Everything the guard needs from the outside world. Tests use a fake; the
 * worker uses `supabaseCostStore`.
 *
 * Read-only on purpose: the day is written by `ai_reserve` and `ai_settle`
 * only, so there is exactly one place that can charge it.
 */
export interface CostStore {
  readDaily(ownerId: string): Promise<DailyUsage | null>;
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
  at?: Date;
}

export type GuardOutcome =
  | { allowed: true; day: string; spentCents: number; stopReason: null }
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
 * The check the loop makes before it spends.
 *
 * Order: run caps → today's total. A refusal always writes the stop; the
 * caller must not continue the loop on `allowed: false`.
 *
 * `allowed: true` is permission to try, not proof the day will accept the
 * call: `ai_reserve` re-checks under its lock and stays the authority.
 */
export async function guardModelCall(input: GuardInput): Promise<GuardOutcome> {
  const limits = input.limits ?? DEFAULT_COST_LIMITS;
  const at = input.at ?? new Date();

  const runCheck = checkRunCaps(input.run, limits);
  if (!runCheck.ok) return stop(input, runCheck);

  const daily = await input.store.readDaily(input.run.ownerId);
  const dailyCheck = checkDailyCap(daily, input.estimateCents, limits, at);
  if (!dailyCheck.ok) return stop(input, dailyCheck);

  return {
    allowed: true,
    day: utcDay(at),
    spentCents: dailyCentsFor(daily, at),
    stopReason: null,
  };
}

// ---------------------------------------------------------------------------
// The real store
// ---------------------------------------------------------------------------

interface RpcRow {
  day?: string;
  cents?: number;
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
 * The Postgres side. `daily_spend_state` is read-only for the guard; the
 * writes live in `ai_reserve` and `ai_settle`.
 */
export function supabaseCostStore(admin: CostAdminLike): CostStore {
  return {
    async readDaily(ownerId) {
      const { data, error } = await admin.rpc('daily_spend_state', { p_owner_id: ownerId });

      if (error) throw new Error(`Could not read today's spend: ${error.message}`);

      const row = (data ?? {}) as RpcRow;
      if (typeof row.day !== 'string') return null;

      return { day: row.day, cents: Math.max(0, Math.trunc(Number(row.cents ?? 0))) };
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
