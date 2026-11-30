/**
 * Scoreboard arithmetic, kept pure so it can be unit-tested without a database.
 *
 * The SQL in `scoreboard()` produces raw counts (n) only. Every percentage is
 * computed here, which is what lets the screen grey out a rate whose sample is
 * too small instead of showing a confident-looking 100% off two rows.
 */

/** The roadmap's rule: rates under n = 30 are not evidence. */
export const SCOREBOARD_MIN_SAMPLE = 30;

export interface FunnelStage {
  stage: string;
  n: number;
}

export interface FunnelRate extends FunnelStage {
  /** Percentage of the previous stage, or null when the sample is too small. */
  rate: number | null;
  /** The stage before it, or null for the first row. */
  previous: number | null;
  /** True when the previous stage had at least `min` rows. */
  enough: boolean;
}

export function funnelRates(
  stages: FunnelStage[],
  min = SCOREBOARD_MIN_SAMPLE,
): FunnelRate[] {
  return stages.map((stage, index) => {
    const previous = index > 0 ? stages[index - 1].n : null;
    const enough = previous !== null && previous >= min;
    const rate = enough && previous !== null && previous > 0
      ? (stage.n / previous) * 100
      : null;
    return { ...stage, previous, enough, rate };
  });
}

/** `$12.34`, `$1,200`-ish readability, and an em dash when it is unknown. */
export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—';
  const sign = cents < 0 ? '-' : '';
  const value = Math.abs(cents) / 100;
  return `${sign}$${value.toFixed(value >= 1000 ? 0 : 2)}`;
}

/** `3.2%`, or an em dash when the denominator was zero. */
export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)}%`;
}

/** A bounce rate over 3% is the phase 0 breaker's threshold. */
export function bounceIsBreaching(pct: number | null | undefined): boolean {
  return typeof pct === 'number' && Number.isFinite(pct) && pct > 3;
}

/** Any recorded complaint pauses sending, so any value above zero is a breach. */
export function complaintIsBreaching(count: number | null | undefined): boolean {
  return typeof count === 'number' && Number.isFinite(count) && count > 0;
}
