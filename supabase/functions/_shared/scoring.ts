import type { PageEvidence } from './providers/website.ts';

/**
 * STERLING scoring.
 *
 * Deterministic and explainable on purpose: every point traces to something
 * that was actually observed, and every reason is stored. No model call is
 * involved, so the same lead always scores the same way and nothing can be
 * hallucinated into a score.
 *
 * Phase 11 adds prospect criteria. A criterion can only add points when the
 * signal behind it was actually observed; when the observation needs a provider
 * we do not have (Google review data), the signal stays `null` and scores
 * nothing. `null` means "not observed", never "false".
 */

export type LeadCriterion = 'outdated_site' | 'unanswered_reviews' | 'no_ai_offer';

export const LEAD_CRITERIA: LeadCriterion[] = ['outdated_site', 'unanswered_reviews', 'no_ai_offer'];

export interface SiteSignals {
  outdated_site: boolean | null;
  no_ai_offer: boolean | null;
  unanswered_reviews: boolean | null;
  notes: string[];
}

export interface CatalogService {
  key: string;
  name: string;
  enabled: boolean;
  price_cents: number | null;
  min_price_cents: number | null;
  max_price_cents: number | null;
}

export interface ScoreInput {
  businessName: string;
  industry: string | null;
  location: string | null;
  website: string | null;
  page: PageEvidence | null;
  pageFailure: string | null;
  evidenceCount: number;
  hasContact: boolean;
  industries: string[];
  geography: string[];
  catalog: CatalogService[];
  /** Criteria the owner asked the engine to look for. */
  criteria?: LeadCriterion[];
}

export interface ScoreOutput {
  score: number;
  breakdown: Record<string, number>;
  reasons: string[];
  confidence: number;
  recommendedKey: string | null;
  recommendedName: string | null;
  priceRange: { minCents: number; maxCents: number } | null;
  signals: SiteSignals;
  criteriaMatched: LeadCriterion[];
}

/**
 * The rubric. It sums to exactly 100.
 *
 * Contact and reachability stay the heaviest signals because an unreachable
 * business cannot be sold to; `criteria_match` carries the remaining 8 points
 * and is awarded only for criteria that were observed and matched.
 */
const WEIGHTS = {
  industry_match: 20,
  location_match: 12,
  website_present: 8,
  site_reachable: 15,
  contact_found: 18,
  content_depth: 10,
  https: 4,
  evidence: 5,
  criteria_match: 8,
} as const;

/** Phrases that mean the site already takes bookings/orders without help. */
const AI_OFFER = /(book\s+(now|online|a|an|appointment)|booking|appointments?|reserve|order online|order now|live chat|chat with|schedule|menu)/i;

function matchesAny(haystack: string | null, needles: string[]): boolean {
  if (!haystack || needles.length === 0) return false;
  const value = haystack.toLowerCase();
  return needles.some((needle) => {
    const target = needle.trim().toLowerCase();
    return target.length > 1 && value.includes(target);
  });
}

export function normalizeCriteria(input: unknown): LeadCriterion[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<LeadCriterion>();
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim().toLowerCase() as LeadCriterion;
    if (LEAD_CRITERIA.includes(value)) seen.add(value);
  }
  return LEAD_CRITERIA.filter((criterion) => seen.has(criterion));
}

/**
 * Read the signals a page actually shows. Anything not observed is null.
 * Google review data needs a Places key, so unanswered_reviews stays null until
 * such a provider exists — it is never inferred from prose.
 */
export function observeSignals(page: PageEvidence | null, hasWebsite: boolean): SiteSignals {
  if (!page) {
    return {
      outdated_site: null,
      no_ai_offer: null,
      unanswered_reviews: null,
      notes: hasWebsite
        ? ['The site could not be read, so its age and features are unknown.']
        : ['No website exists, so site criteria cannot be observed.'],
    };
  }

  const reasons: string[] = [];

  const outdated =
    !page.hasHttps || page.wordCount < 250 || page.description.length < 40;

  if (!page.hasHttps) reasons.push('The site is not served over HTTPS.');
  if (page.wordCount < 250) reasons.push(`The page has only ${page.wordCount} words.`);
  if (page.description.length < 40) reasons.push('The page has no real meta description.');

  const text = `${page.title} ${page.description} ${page.text}`;
  const takesBookings = AI_OFFER.test(text);
  if (takesBookings) {
    reasons.push('The site already offers booking, ordering or chat.');
  } else {
    reasons.push('Nothing on the site takes bookings, orders or questions automatically.');
  }

  reasons.push('Review counts need a Google Places key, which is not configured.');

  return {
    outdated_site: outdated,
    no_ai_offer: !takesBookings,
    unanswered_reviews: null,
    notes: reasons,
  };
}

export function scoreLead(input: ScoreInput): ScoreOutput {
  const criteria = normalizeCriteria(input.criteria);

  const breakdown: Record<string, number> = {
    industry_match: 0,
    location_match: 0,
    website_present: 0,
    site_reachable: 0,
    contact_found: 0,
    content_depth: 0,
    https: 0,
    evidence: 0,
    criteria_match: 0,
  };
  const reasons: string[] = [];

  if (matchesAny(input.industry, input.industries)) {
    breakdown.industry_match = WEIGHTS.industry_match;
    reasons.push(`Industry matches the configured targets (${input.industry}).`);
  } else if (input.industry) {
    reasons.push(`Industry "${input.industry}" is outside the configured targets.`);
  }

  if (matchesAny(input.location, input.geography)) {
    breakdown.location_match = WEIGHTS.location_match;
    reasons.push(`Located in a configured area (${input.location}).`);
  } else if (input.location) {
    reasons.push(`Location "${input.location}" is outside the configured areas.`);
  }

  if (input.website) {
    breakdown.website_present = WEIGHTS.website_present;
    reasons.push('A public website was found.');
  } else {
    reasons.push('No website was found for this business.');
  }

  if (input.page) {
    breakdown.site_reachable = WEIGHTS.site_reachable;
    reasons.push(`Website responded with HTTP ${input.page.httpStatus}.`);

    if (input.page.hasHttps) {
      breakdown.https = WEIGHTS.https;
    } else {
      reasons.push('Website is not served over HTTPS.');
    }

    const depth = input.page.wordCount;
    const described = input.page.description.length >= 40;

    if (depth >= 250 && described) {
      breakdown.content_depth = WEIGHTS.content_depth;
      reasons.push(`Page has ${depth} words and a meta description.`);
    } else if (depth > 0 || described) {
      breakdown.content_depth = Math.round(WEIGHTS.content_depth / 2);
      reasons.push(
        `Thin or incomplete page content (${depth} words${described ? '' : ', no meta description'}).`,
      );
    } else {
      reasons.push('The page returned almost no readable content.');
    }
  } else if (input.website) {
    reasons.push(input.pageFailure ?? 'The website could not be read.');
  }

  if (input.hasContact) {
    breakdown.contact_found = WEIGHTS.contact_found;
    reasons.push('A public contact address was found.');
  } else {
    reasons.push('No public contact address was found yet.');
  }

  const evidenceScore = Math.min(WEIGHTS.evidence, input.evidenceCount * 2);
  if (evidenceScore > 0) {
    breakdown.evidence = evidenceScore;
    reasons.push(`${input.evidenceCount} source(s) captured with timestamps.`);
  }

  // Criteria: only observed, matching criteria earn points, and the award is
  // proportional to how many of the requested criteria were matched.
  const signals = observeSignals(input.page, Boolean(input.website));
  const matched = criteria.filter((criterion) => signals[criterion] === true);
  if (criteria.length > 0 && matched.length > 0) {
    breakdown.criteria_match = Math.round(
      (WEIGHTS.criteria_match * matched.length) / criteria.length,
    );
    reasons.push(`Matches ${matched.join(', ')} — the criteria this run asked for.`);
  } else if (criteria.length === 0) {
    reasons.push('No prospect criteria are configured, so none scored.');
  } else {
    reasons.push('None of the requested criteria were observed on this lead.');
  }

  const score = Object.values(breakdown).reduce((total, value) => total + value, 0);

  const confidence =
    Math.round(
      Math.min(1, (input.evidenceCount / 3) * 0.6 + (input.page ? 0.4 : 0)) * 1000,
    ) / 1000;

  const recommendation = recommendService(input, signals);

  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    breakdown,
    reasons,
    confidence,
    recommendedKey: recommendation.key,
    recommendedName: recommendation.name,
    priceRange: recommendation.priceRange,
    signals,
    criteriaMatched: matched,
  };
}

/**
 * Pick a service from the approved catalog only. If nothing in the catalog is
 * enabled and priced, no service is recommended — the owner is told to set
 * prices instead of being shown an invented figure.
 */
function recommendService(
  input: ScoreInput,
  signals: SiteSignals,
): {
  key: string | null;
  name: string | null;
  priceRange: { minCents: number; maxCents: number } | null;
} {
  const priced = input.catalog.filter(
    (service) =>
      service.enabled &&
      (service.price_cents !== null ||
        (service.min_price_cents !== null && service.max_price_cents !== null)),
  );

  if (priced.length === 0) {
    return { key: null, name: null, priceRange: null };
  }

  const weakSite =
    !input.page ||
    !input.page.hasHttps ||
    input.page.wordCount < 250 ||
    input.page.description.length < 40;

  const preference = !input.website
    ? ['landing_page', 'google_business_profile', 'website_audit']
    : weakSite || signals.outdated_site === true
      ? ['website_audit', 'landing_page', 'google_business_profile']
      : signals.no_ai_offer === true
        ? ['landing_page', 'google_business_profile', 'content_starter']
        : !input.hasContact
          ? ['google_business_profile', 'content_starter', 'landing_page']
          : ['content_starter', 'review_request_kit', 'enquiry_followup'];

  const chosen =
    preference
      .map((key) => priced.find((service) => service.key === key))
      .find((service): service is CatalogService => Boolean(service)) ?? priced[0];

  const minCents = chosen.min_price_cents ?? chosen.price_cents ?? 0;
  const maxCents = chosen.max_price_cents ?? chosen.price_cents ?? minCents;

  return { key: chosen.key, name: chosen.name, priceRange: { minCents, maxCents } };
}
