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

