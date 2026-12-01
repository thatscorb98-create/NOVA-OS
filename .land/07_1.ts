import {
  checkDailyCap,
  checkRunCaps,
  dailyCentsFor,
  DEFAULT_COST_LIMITS,
  guardModelCall,
  type CostLimits,
  type CostStore,
  type DailyUsage,
  type RunUsage,
  utcDay,
} from '../_shared/tools/cost_guard.ts';

/**
 * Phase 0, step 4 tests — the cost guard.
 *
 *   deno test --allow-env supabase/functions/tests/cost_guard_test.ts
 *
 * Offline: the guard is pure plus a fake store. No database, no provider, no
 * model call.
 *
 * The daily cap is enforced in SQL inside `ai_reserve`
 * (`20261201120000_phase0_daily_cap_in_ai_reserve.sql`), which is what makes it
 * apply to every model call. The SQL side of the same cap is asserted against a
 * real Postgres in `supabase/tests/local/postgres_suite.mjs`; this file asserts
 * the guard's arithmetic and that the guard is read-only, so it cannot charge a
 * day that `ai_reserve` has already charged.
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
  /** Stands in for `ai_reserve` charging the estimate to the day. */
  charge: (cents: number) => void;
  reads: string[];
  stops: { runId: string; ownerId: string; reason: string }[];
}

function fakeStore(options: { cents?: number; day?: string } = {}): FakeStore {
  let cents = options.cents ?? 0;
  const day = options.day ?? DAY;
  const reads: string[] = [];
  const stops: FakeStore['stops'] = [];

  const store: CostStore = {
    async readDaily(ownerId: string): Promise<DailyUsage> {
      reads.push(ownerId);
      return { day, cents };
    },

    async stopRun(input) {
      stops.push(input);
    },
  };

  return {
    store,
    cents: () => cents,
    charge: (amount: number) => {
      cents += amount;
    },
    reads,
    stops,
  };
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

