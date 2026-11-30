import {
  bounceIsBreaching,
  complaintIsBreaching,
  funnelRates,
  money,
  percent,
  SCOREBOARD_MIN_SAMPLE,
} from '../../../src/lib/cloud/scoreboard-math.ts';

/**
 * Phase 2 scoreboard arithmetic.
 *
 * The SQL in `scoreboard()` needs a real Postgres to run; these tests pin the
 * rule that decides whether a rate may be shown at all, which is the part that
 * would otherwise turn two sends into a confident-looking 100%.
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
  }
}

const stage = (name: string, n: number) => ({ stage: name, n });

Deno.test('the sample floor is the roadmap thirty', () => {
  assertEquals(SCOREBOARD_MIN_SAMPLE, 30, 'sample floor');
});

Deno.test('the first stage has no rate', () => {
  const [sent] = funnelRates([stage('sent', 100)]);
  assertEquals(sent.rate, null, 'first stage rate');
  assertEquals(sent.previous, null, 'first stage previous');
  assertEquals(sent.enough, false, 'first stage sample');
});

Deno.test('a rate is withheld under thirty rows', () => {
  const rows = funnelRates([stage('sent', 29), stage('delivered', 20)]);
  assertEquals(rows[1].enough, false, 'under thirty is not enough');
  assertEquals(rows[1].rate, null, 'a small sample must not produce a rate');
});

Deno.test('a rate appears at exactly thirty rows', () => {
  const rows = funnelRates([stage('sent', 30), stage('delivered', 15)]);
  assertEquals(rows[1].enough, true, 'thirty is enough');
  assertEquals(rows[1].rate, 50, 'fifteen of thirty');
});

Deno.test('rates chain against the previous stage, not the first', () => {
  const rows = funnelRates([
    stage('sent', 100),
    stage('delivered', 90),
    stage('replied', 9),
  ]);
  assertEquals(rows[1].rate, 90, 'delivered/sent');
  assertEquals(rows[2].rate, 10, 'replied/delivered');
});

Deno.test('a zero denominator yields no rate instead of infinity', () => {
  const rows = funnelRates([stage('sent', 40), stage('delivered', 0), stage('replied', 0)]);
  assertEquals(rows[1].rate, 0, 'zero of forty is a real zero');
  assertEquals(rows[2].rate, null, 'zero of zero is not a rate');
});

Deno.test('money and percent never print a fake zero', () => {
  assertEquals(money(null), '—', 'unknown money');
  assertEquals(money(0), '$0.00', 'zero money');
  assertEquals(money(1234), '$12.34', 'cents');
  assertEquals(money(-500), '-$5.00', 'negative');
  assertEquals(percent(null), '—', 'unknown percent');
  assertEquals(percent(3.25), '3.3%', 'one decimal');
});

Deno.test('breach thresholds match the phase 0 breaker', () => {
  assertEquals(bounceIsBreaching(3), false, 'three percent is at the limit, not over');
  assertEquals(bounceIsBreaching(3.01), true, 'over three percent breaches');
  assertEquals(bounceIsBreaching(null), false, 'no data is not a breach');
  assertEquals(complaintIsBreaching(0), false, 'no complaint');
  assertEquals(complaintIsBreaching(1), true, 'any complaint breaches');
});

Deno.test('empty funnel input stays empty', () => {
  const rows = funnelRates([]);
  assert(rows.length === 0, 'empty input must stay empty');
});
