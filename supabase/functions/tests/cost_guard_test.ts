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

// --- the guard --------------------------------------------------------------

Deno.test('the guard only reads the day; it cannot charge it', () => {
  const fake = fakeStore();
  assert(
    Object.keys(fake.store).sort().join(',') === 'readDaily,stopRun',
    'the store port has no writer, so a guard that runs twice cannot charge twice',
  );
});

Deno.test('a call inside every cap is allowed after reading today once', async () => {
  const fake = fakeStore({ cents: 20 });
  const outcome = await guardModelCall({ store: fake.store, run: run(), estimateCents: 4, at: NOW });

  assert(outcome.allowed, 'the call is allowed');
  assert(outcome.allowed && outcome.spentCents === 20, 'the guard reports what today already holds');
  assert(outcome.allowed && outcome.day === DAY, 'the guard reports the day it checked');
  assert(fake.reads.length === 1, 'the day is read once');
  assert(fake.stops.length === 0, 'nothing was stopped');
  assert(fake.cents() === 20, 'the guard did not add to the day; ai_reserve does that');
});

Deno.test('a step cap refuses the call and writes the stop before reading the day', async () => {
  const fake = fakeStore();
  const outcome = await guardModelCall({
    store: fake.store,
    run: run({ steps: 25 }),
    estimateCents: 4,
    at: NOW,
  });

  assert(!outcome.allowed, 'the call is refused');
  assert(!outcome.allowed && outcome.reason === 'step_cap', 'the reason is the step cap');
  assert(fake.reads.length === 0, 'a capped run is refused before the day is even read');
  assert(fake.stops.length === 1, 'the run is stopped once');
  assert(fake.stops[0].reason.startsWith('step_cap: '), 'the stored reason is prefixed with its class');
  assert(fake.stops[0].runId === 'run-1' && fake.stops[0].ownerId === 'owner-1', 'the stop names the run and owner');
});

Deno.test('a day already at the cap refuses the call and stops the run', async () => {
  const fake = fakeStore({ cents: 96 });
  const outcome = await guardModelCall({ store: fake.store, run: run(), estimateCents: 5, at: NOW });

  assert(!outcome.allowed && outcome.reason === 'daily_cap', 'the refusal is a daily cap');
  if (!outcome.allowed) {
    assert(outcome.detail.includes('before the model call'), 'the detail says the call did not run');
    assert(outcome.detail.includes('96'), 'the detail names what today already spent');
  }
  assert(fake.stops.length === 1, 'the run is stopped');
  assert(fake.stops[0].reason.startsWith('daily_cap: '), 'the stored reason is a daily cap');
  assert(fake.cents() === 96, 'a refusal charges nothing');
});

Deno.test('a full total from yesterday does not stop today', async () => {
  const fake = fakeStore({ cents: 100, day: '2026-11-30' });
  const outcome = await guardModelCall({ store: fake.store, run: run(), estimateCents: 5, at: NOW });

  assert(outcome.allowed, 'yesterday exhausting the cap does not refuse a call today');
  assert(outcome.allowed && outcome.spentCents === 0, 'today starts at zero');
  assert(fake.stops.length === 0, 'nothing was stopped');
});

// --- the forced runaway -----------------------------------------------------

Deno.test('a forced runaway stops at the step cap and stays inside the daily cap', async () => {
  const fake = fakeStore();
  const limits = DEFAULT_COST_LIMITS;

  let steps = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let refusal: { reason: string; detail: string } | null = null;

  // A loop whose tool always fails: every iteration spends one cent (as
  // `ai_reserve` would) and logs a step, so only the caps can end it.
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const outcome = await guardModelCall({
      store: fake.store,
      run: run({ steps, tokensIn, tokensOut }),
      limits,
      estimateCents: 1,
      at: NOW,
    });

    if (!outcome.allowed) {
      refusal = { reason: outcome.reason, detail: outcome.detail };
      break;
    }

    fake.charge(1);
    steps += 1;
    tokensIn += 100;
    tokensOut += 40;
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
      at: NOW,
    });

    if (!outcome.allowed) {
      refusal = outcome.reason;
      break;
    }

    fake.charge(10);
    steps += 1;
  }

  assert(steps === 5, `five 10-cent calls fit a 50-cent day, not ${steps}`);
  assert(refusal === 'daily_cap', 'the sixth call is refused by the daily cap');
  assert(fake.cents() === 50, 'the day total landed exactly on the cap');
  assert(fake.stops.length === 1, 'the run was stopped');
});
