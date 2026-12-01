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
