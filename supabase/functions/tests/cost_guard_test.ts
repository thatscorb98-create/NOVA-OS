import {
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
