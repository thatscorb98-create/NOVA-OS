/**
 * Outreach compliance helpers.
 *
 * Four rules drive this file:
 *   1. The body of a draft only ever restates facts the pipeline already stored.
 *      No model call, no invented compliment, no invented claim about the site.
 *   2. Every send is re-checked at send time, not just at draft time: suppression,
 *      the owner's toggle, the autonomy mode, the daily cap, the sender's
 *      verification and — since the safety baseline — the compliance footer,
 *      the deliverability breaker, geography and the freshness of the evidence.
 *   3. The footer is assembled here, in code, from the owner's own settings. A
 *      draft never carries it and a model never writes it.
 *   4. Every refusal is a sentence the owner can act on.
 */

export const UNSUBSCRIBE_LINE =
  'If you would rather not hear from me again, reply with the word STOP and I will remove you and not contact you again.';

/** A stated observation older than this may not be sent; the lead is re-checked. */
export const FRESHNESS_DAYS = 7;

/** Deliverability breaker, matching the SQL in phase 0's migration. */
export const BOUNCE_LIMIT = 0.03;
export const BOUNCE_MIN_SAMPLES = 10;
export const DELIVERABILITY_WINDOW_DAYS = 30;

/** With no areas configured, cold email is restricted to the United States. */
export const DEFAULT_GEOGRAPHY = ['united states', 'usa', 'us'];

/**
 * US states and DC, so "Austin, Texas" counts as the United States when the
 * owner has configured no areas. Two-letter codes are matched as whole words.
 */
const US_STATES = [
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut',
  'delaware', 'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa',
  'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan',
  'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska', 'nevada',
  'new hampshire', 'new jersey', 'new mexico', 'new york', 'north carolina',
  'north dakota', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'rhode island',
  'south carolina', 'south dakota', 'tennessee', 'texas', 'utah', 'vermont',
  'virginia', 'washington', 'west virginia', 'wisconsin', 'wyoming',
  'district of columbia',
];

const US_STATE_CODES = new Set([
  'al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'fl', 'ga', 'hi', 'id', 'il', 'in',
  'ia', 'ks', 'ky', 'la', 'me', 'md', 'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv',
  'nh', 'nj', 'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri', 'sc', 'sd', 'tn',
  'tx', 'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy', 'dc',
]);

export interface DraftFacts {
  businessName: string;
  contactName: string | null;
  companyName: string;
  serviceName: string | null;
  priceCents: number | null;
  deliveryDays: number;
  observed: string[];
  website: string | null;
}

function firstName(full: string | null): string | null {
  if (!full) return null;
  const first = full.trim().split(/\s+/)[0];
  return first.length >= 2 ? first : null;
}

function money(cents: number | null): string | null {
  if (cents === null || cents <= 0) return null;
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/**
 * The one observation we lead with. Chosen from stored scoring reasons, in a
 * fixed order, so the same lead always produces the same email.
 */
function leadObservation(facts: DraftFacts): string | null {
  const reasons = facts.observed.map((reason) => reason.toLowerCase());

  if (!facts.website) {
    return 'I could not find a website for the business, so anyone searching for you has nothing of yours to land on.';
  }
  if (reasons.some((reason) => reason.includes('not served over https'))) {
    return 'Your site is served over plain HTTP, which browsers now mark as not secure before a visitor reads a word.';
  }
  if (reasons.some((reason) => reason.includes('thin or incomplete'))) {
    return 'Your homepage carries very little text and no meta description, so search engines have little to work with.';
  }
  if (reasons.some((reason) => reason.includes('no public contact address'))) {
    return 'I could not find a public contact address on the site, which makes it harder for a ready customer to reach you.';
  }
  if (reasons.some((reason) => reason.includes('could not be read'))) {
    return 'Your site did not respond when I tried to read it, which may be costing you visitors.';
  }

  return null;
}

export function buildDraft(facts: DraftFacts): { subject: string; body: string } {
  const greeting = firstName(facts.contactName) ?? 'there';
  const observation = leadObservation(facts);
  const price = money(facts.priceCents);

  const subject = facts.serviceName
    ? `${facts.businessName}: ${facts.serviceName.toLowerCase()}`
    : `A note about ${facts.businessName}`;

  const lines: string[] = [
    `Hi ${greeting},`,
    '',
    `I am ${facts.companyName}. I help small businesses with the practical side of being found online.`,
  ];

  if (observation) {
    lines.push('', observation);
  }

  if (facts.serviceName) {
    const offer = price
      ? `I can put together a ${facts.serviceName.toLowerCase()} for ${facts.businessName} for ${price}, delivered in about ${facts.deliveryDays} days.`
      : `I can put together a ${facts.serviceName.toLowerCase()} for ${facts.businessName}, delivered in about ${facts.deliveryDays} days.`;

    lines.push('', offer);
  }

  lines.push(
    '',
    'If that is useful, reply to this email and I will send the details before you commit to anything.',
    '',
    UNSUBSCRIBE_LINE,
    '',
    facts.companyName,
  );

  return { subject: subject.slice(0, 180), body: lines.join('\n').slice(0, 4000) };
}

// ---------------------------------------------------------------------------
// Compliance footer
// ---------------------------------------------------------------------------

export interface ComplianceIdentity {
  senderName: string | null;
  postalAddress: string | null;
}

/**
 * The footer is appended by code at send time, never written by a draft or a
 * model. Both parts are required by the gate, so this function never produces a
 * partial footer silently: it returns null when either part is missing.
 */
export function complianceFooter(identity: ComplianceIdentity): string | null {
  const sender = (identity.senderName ?? '').trim();
  const postal = (identity.postalAddress ?? '').trim();
  if (!sender || !postal) return null;

  return [sender, postal.replace(/\s*\n\s*/g, ', ')].join('\n');
}

/**
 * Append what the body is missing: the STOP line and the sender/postal block.
 *
 * Idempotent: sending the same body twice does not duplicate the footer, so a
 * retried send cannot double it. Returns the body unchanged when the owner has
 * no footer yet — the gate refuses before this is reached.
 */
export function appendComplianceFooter(
  body: string,
  identity: ComplianceIdentity & { companyName?: string | null },
): string {
  const footer = complianceFooter(identity);
  if (!footer) return body;

  const text = body.trimEnd();
  const parts: string[] = [text];

  if (!text.toLowerCase().includes('reply with the word stop')) {
    parts.push('', UNSUBSCRIBE_LINE);
  }

  const postal = (identity.postalAddress ?? '').trim();
  if (!text.includes(postal) || !text.includes((identity.senderName ?? '').trim())) {
    parts.push('', footer);
  }

  return parts.join('\n').slice(0, 8000);
}

// ---------------------------------------------------------------------------
// List-Unsubscribe
// ---------------------------------------------------------------------------

function validEmail(value: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

/**
 * RFC 2369 / RFC 8058 headers for the one-click unsubscribe a mailbox provider
 * expects. Only produced when a real reply-to address exists; an empty or
 * malformed address yields no header rather than a broken one.
 *
 * AgentMail accepts a `headers` object on send. Whether the mailbox honours the
 * one-click POST is the provider's behaviour, not ours: we can only send it.
 */
export function unsubscribeHeaders(replyTo: string | null | undefined): Record<string, string> {
  const target = (replyTo ?? '').trim().toLowerCase();
  if (!validEmail(target)) return {};

  return {
    'List-Unsubscribe': `<mailto:${target}?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

// ---------------------------------------------------------------------------
// Deliverability breaker
// ---------------------------------------------------------------------------

export interface DeliverabilityState {
  bounceRate: number;
  bounces: number;
  complaints: number;
  samples: number;
  windowDays: number;
}

/**
 * The breaker rule, in one place:
 *   any complaint in the window pauses sending, and
 *   a bounce rate above 3% pauses it once at least 10 sends are in the window.
 *
 * The sample floor stops a brand-new account from being paused by one bounce in
 * three sends. The owner cannot clear this from the app: the window slides, and
 * complaints pause for the full window.
 */
export function deliverabilityBlockedReason(state: DeliverabilityState | null | undefined): string | null {
  if (!state) return null;

  const complaints = Number(state.complaints ?? 0);
  if (complaints > 0) {
    return `Sending is paused: ${complaints} spam complaint(s) in the last ${state.windowDays} days.`;
  }

  const samples = Number(state.samples ?? 0);
  const rate = Number(state.bounceRate ?? 0);
  if (samples >= BOUNCE_MIN_SAMPLES && rate > BOUNCE_LIMIT) {
    return `Sending is paused: the bounce rate is ${(rate * 100).toFixed(1)}% over the last ${state.windowDays} days (limit 3%).`;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Freshness
// ---------------------------------------------------------------------------

/**
 * A first-touch draft may only be sent while the evidence behind it is fresh.
 * Replies and follow-ups are exempt: the customer wrote to us, so the age of a
 * website check is not what the message is about.
 */
export function freshnessBlockedReason(
  lastEvidenceAt: string | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!lastEvidenceAt) {
    return 'The observation in this draft has no recorded capture time, so it cannot be sent.';
  }

  const captured = Date.parse(lastEvidenceAt);
  if (!Number.isFinite(captured)) {
    return 'The observation in this draft has an unreadable capture time, so it cannot be sent.';
  }

  const ageMs = now - captured;
  if (ageMs <= FRESHNESS_DAYS * 86_400_000) return null;

  const days = Math.floor(ageMs / 86_400_000);
  return `The observation in this draft was captured ${days} days ago (limit ${FRESHNESS_DAYS}); the lead is being re-checked.`;
}

// ---------------------------------------------------------------------------
// Geography
// ---------------------------------------------------------------------------

function normalizePlace(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsLocation(location: string): boolean {
  const loc = normalizePlace(location);
  if (!loc) return false;

  if (loc.includes('united states') || loc.includes('usa')) return true;
  if (US_STATES.some((state) => loc.includes(state))) return true;

  return loc.split(' ').some((token) => US_STATE_CODES.has(token));
}

function placeMatches(location: string, place: string): boolean {
  const loc = normalizePlace(location);
  const plc = normalizePlace(place);
  if (!loc || !plc) return false;

  // Short values are country codes or abbreviations: only whole words count, so
  // "us" does not match "Australia".
  if (plc.length <= 3) {
    const pattern = new RegExp(`(^|\\s)${plc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|\\s)`);
    return pattern.test(loc);
  }

  return loc.includes(plc) || plc.includes(loc);
}

/**
 * Cold email goes only to an area the owner listed. With no areas configured the
 * default is the United States, per the roadmap — never "everywhere".
 */
export function geographyBlockedReason(
  location: string | null | undefined,
  geography: string[] | null | undefined,
): string | null {
  const areas = (geography ?? []).map((item) => item.trim()).filter(Boolean);
  const allowed = areas.length > 0 ? areas : DEFAULT_GEOGRAPHY;

  if (!location || !location.trim()) {
    return `This lead has no location recorded, so it cannot be checked against ${allowed.join(' / ')}.`;
  }

  if (allowed.some((place) => placeMatches(location, place))) return null;

  // The default is "US only", which has to include a US city and state name.
  if (areas.length === 0 && isUsLocation(location)) return null;

  return `That lead is outside the areas outreach is limited to (${allowed.join(', ')}).`;
}

// ---------------------------------------------------------------------------
// The send gate
// ---------------------------------------------------------------------------

export interface SendGateInput {
  emailEnabled: boolean;
  autonomyMode: string;
  accountEnabled: boolean;
  accountVerified: boolean;
  suppressed: boolean;
  sentToday: number;
  dailyCap: number;
  providerConfigured: boolean;
  /** Rolling seven-day limit. Omitted only by callers that predate it. */
  sentThisWeek?: number;
  weeklyCap?: number;
  /** Phase 0: the footer identity. Empty values block every cold email. */
  senderName?: string | null;
  postalAddress?: string | null;
  /** Phase 0: trailing deliverability, from email_send_allowance. */
  deliverability?: DeliverabilityState | null;
  /** Phase 0: freshness of the evidence behind a first-touch draft. */
  lastEvidenceAt?: string | null;
  /** Phase 0: true for a first-touch draft, false for a reply or follow-up. */
  requiresFreshness?: boolean;
  /** Phase 0: the lead's location and the owner's allowed areas. */
  leadLocation?: string | null;
  geography?: string[] | null;
  requiresGeography?: boolean;
  now?: number;
}

/** Returns the first blocking reason, or null when a send may proceed. */
export function sendBlockedReason(input: SendGateInput): string | null {
  if (!input.providerConfigured) return 'No email provider is configured on this project.';
  if (!input.emailEnabled) return 'Email is switched off in company settings.';
  if (!['outreach', 'sales', 'revenue', 'full'].includes(input.autonomyMode)) {
    return `The company mode is "${input.autonomyMode}"; email needs outreach or higher.`;
  }
  if (!input.accountEnabled) return 'The sending account is disabled.';
  if (!input.accountVerified) return 'The sending account has not been verified yet.';
  if (input.suppressed) return 'That address is on the suppression list.';

  // Compliance footer: without both parts there is no lawful cold email.
  if (!(input.senderName ?? '').trim()) {
    return 'No sender name is set, so no cold email can be sent. Add one in Company → Compliance.';
  }
  if (!(input.postalAddress ?? '').trim()) {
    return 'No postal address is set, so no cold email can be sent. Add one in Company → Compliance.';
  }

  const breaker = deliverabilityBlockedReason(input.deliverability);
  if (breaker) return breaker;

  if (input.requiresGeography) {
    const geography = geographyBlockedReason(input.leadLocation, input.geography);
    if (geography) return geography;
  }

  if (input.requiresFreshness) {
    const stale = freshnessBlockedReason(input.lastEvidenceAt, input.now);
    if (stale) return stale;
  }

  if (input.dailyCap <= 0) return 'The daily email cap is zero.';
  if (input.sentToday >= input.dailyCap) {
    return `The daily email cap (${input.dailyCap}) is already reached.`;
  }
  if (typeof input.weeklyCap === 'number') {
    if (input.weeklyCap <= 0) return 'The weekly email cap is zero.';
    if ((input.sentThisWeek ?? 0) >= input.weeklyCap) {
      return `The weekly email cap (${input.weeklyCap}) is already reached.`;
    }
  }
  return null;
}
