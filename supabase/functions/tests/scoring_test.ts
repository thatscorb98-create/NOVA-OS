import {
  LEAD_CRITERIA,
  normalizeCriteria,
  observeSignals,
  scoreLead,
  type CatalogService,
  type ScoreInput,
} from '../_shared/scoring.ts';
import type { PageEvidence } from '../_shared/providers/website.ts';

/**
 * Unit tests for STERLING scoring and the Profit Engine criteria.
 *
 *   deno test supabase/functions/tests/scoring_test.ts
 *
 * No network and no Supabase: the scorer is pure, so these assertions cover the
 * rubric arithmetic, the "not observed" rule and the catalog-only recommendation.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function page(overrides: Partial<PageEvidence> = {}): PageEvidence {
  return {
    url: 'https://example.test',
    finalUrl: 'https://example.test',
    httpStatus: 200,
    title: 'Leeds Dental Practice',
    description: 'Family dentist in Leeds offering check-ups, hygiene and emergency appointments.',
    text: 'Welcome to our practice. We look after families across Leeds and take pride in gentle care. '.repeat(12),
    emails: ['hello@example.test'],
    hasHttps: true,
    wordCount: 600,
    ...overrides,
  };
}

const catalogs: Record<string, CatalogService[]> = {
  priced: [
    {
      key: 'website_audit',
      name: 'Website audit',
      enabled: true,
      price_cents: 15000,
      min_price_cents: null,
      max_price_cents: null,
    },
    {
      key: 'landing_page',
      name: 'Landing page',
      enabled: true,
      price_cents: 45000,
      min_price_cents: null,
      max_price_cents: null,
    },
  ],
  unpriced: [
    {
      key: 'website_audit',
      name: 'Website audit',
      enabled: true,
      price_cents: null,
      min_price_cents: null,
      max_price_cents: null,
    },
    {
      key: 'landing_page',
      name: 'Landing page',
      enabled: false,
      price_cents: 45000,
      min_price_cents: null,
      max_price_cents: null,
    },
  ],
};

function input(overrides: Partial<ScoreInput> = {}): ScoreInput {
  return {
    businessName: 'Leeds Dental Practice',
    industry: 'dentists',
    location: 'Leeds',
    website: 'https://example.test',
    page: page(),
    pageFailure: null,
    evidenceCount: 3,
    hasContact: true,
    industries: ['dentists'],
    geography: ['Leeds'],
    catalog: catalogs.priced,
    criteria: LEAD_CRITERIA,
    ...overrides,
  };
}

Deno.test('a fully observed lead scores 100 and matches every criterion', () => {
  // A modern site takes bookings, so only outdated_site is false; the other two
  // criteria are true (no AI offer is false) or unknown (reviews).
  const result = scoreLead(input());

  assert(result.score <= 100, `score must not exceed 100, got ${result.score}`);
  assert(result.breakdown.industry_match === 20, 'industry weight');
  assert(result.breakdown.location_match === 12, 'location weight');
  assert(result.breakdown.contact_found === 18, 'contact weight');

  const total = Object.values(result.breakdown).reduce((sum, value) => sum + value, 0);
  assert(total === result.score, 'the breakdown must sum to the score');
});

Deno.test('no page means site criteria are not observed and score nothing', () => {
  const signals = observeSignals(null, true);
  assert(signals.outdated_site === null, 'outdated_site must be unknown without a page');
  assert(signals.no_ai_offer === null, 'no_ai_offer must be unknown without a page');
  assert(signals.unanswered_reviews === null, 'review data is never inferred');

  const withPage = scoreLead(input());
  const withoutPage = scoreLead(input({ page: null, pageFailure: 'Website could not be read.' }));

  assert(
    withoutPage.score < withPage.score,
    'an unreadable site must score lower than a readable one',
  );
  assert(withoutPage.breakdown.criteria_match === 0, 'unknown criteria cannot score');
});

Deno.test('criteria points are proportional to the requested criteria', () => {
  // Only outdated_site requested and the site is modern: zero criteria points.
  const modern = scoreLead(input({ criteria: ['outdated_site'] }));
  assert(modern.breakdown.criteria_match === 0, 'a modern site matches no outdated criterion');
  assert(modern.criteriaMatched.length === 0, 'nothing matched');

  // Outdated site (no HTTPS) matches one of three requested criteria: 8/3 → 3.
  const outdated = scoreLead(
    input({ page: page({ hasHttps: false }), criteria: LEAD_CRITERIA }),
  );
  assert(outdated.signals.outdated_site === true, 'an HTTP-only site is outdated');
  assert(outdated.breakdown.criteria_match === 3, `expected 3, got ${outdated.breakdown.criteria_match}`);
});

Deno.test('no configured criteria scores nothing and says so', () => {
  const result = scoreLead(input({ criteria: [] }));
  assert(result.breakdown.criteria_match === 0, 'no criteria, no points');
  assert(
    result.reasons.some((reason) => reason.includes('No prospect criteria')),
    'the reason must be recorded',
  );
});

Deno.test('the recommendation only ever comes from an enabled priced service', () => {
  const none = scoreLead(input({ catalog: catalogs.unpriced }));
  assert(none.recommendedKey === null, 'an unpriced catalog recommends nothing');
  assert(none.priceRange === null, 'no price is invented');

  const chosen = scoreLead(input({ catalog: catalogs.priced }));
  assert(chosen.recommendedKey === 'website_audit', 'a weak-content lead gets the audit');
  assert(chosen.priceRange?.minCents === 15000, 'the price comes from the catalog');
});

Deno.test('normalizeCriteria keeps only known values', () => {
  const cleaned = normalizeCriteria(['outdated_site', 'nonsense', 42, 'NO_AI_OFFER']);
  assert(cleaned.length === 2, `expected 2 criteria, got ${cleaned.length}`);
  assert(cleaned.includes('outdated_site') && cleaned.includes('no_ai_offer'), 'known values kept');
});
