/**
 * Phase 4 — facts from evidence, and the guards on an analyst's verdict.
 *
 * Two rules run through this file:
 *
 *   1. A fact is extracted from stored evidence by code. The model is never
 *      asked to produce one, so "the model invented a phone number" is not a
 *      failure mode that has to be tested for — it cannot happen.
 *   2. A verdict can only point at facts and services that already exist. The
 *      schema restricts the service to an enum of the owner's enabled catalogue
 *      ids; `validateAnalysis` then checks every fact id belongs to this lead
 *      and that the rationale has not smuggled a price into the record.
 *
 * Everything here is pure so the rules can be tested without a database.
 */

import type { JsonSchema } from './llm.ts';

export type FactKind =
  | 'phone'
  | 'address'
  | 'hours'
  | 'services'
  | 'price_signal'
  | 'about'
  | 'contact';

export interface FactCandidate {
  kind: FactKind;
  value: string;
}

export interface EvidenceText {
  title?: string | null;
  description?: string | null;
  text?: string | null;
  emails?: string[];
}

export interface LeadFactRow {
  id: string;
  kind: FactKind;
  value: string;
}

export interface CatalogChoice {
  id: string;
  key: string;
  name: string;
}

export interface AnalysisResult {
  source: 'model' | 'fallback';
  serviceId: string | null;
  serviceKey: string | null;
  serviceName: string | null;
  factIds: string[];
  rationale: string;
  confidence: number;
  disqualify: boolean;
}

export const MAX_FACT_VALUE = 400;
export const MAX_FACTS_PER_LEAD = 12;

/** FNV-1a: a stable short hash for evidence dedupe. Not a security hash. */
export function shortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function clean(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

function clampValue(value: string, max = MAX_FACT_VALUE): string {
  const flat = clean(value);
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** The sentence that contains a match, bounded, so a fact reads on its own. */
function sentenceAround(text: string, index: number, max = 200): string {
  const start = Math.max(
    text.lastIndexOf('.', index) + 1,
    text.lastIndexOf('\n', index) + 1,
    index - 120,
  );
  const stop = text.indexOf('.', index);
  const end = stop === -1 ? Math.min(text.length, index + max) : Math.min(stop + 1, index + max);
  return clampValue(text.slice(Math.max(0, start), end), max);
}

const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)\s?|\b\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}\b/g;
const ADDRESS =
  /\b\d{1,6}\s+[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,5}\s+(?:Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Terrace|Tce|Highway|Hwy|Parade|Close|Crescent|Square)\b/i;
const HOURS =
  /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b[^.]{0,60}?\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b(?:open|opening|closed|hours)\b[^.]{0,80}?\d{1,2}(?::\d{2})?\s?(?:am|pm|a\.m\.|p\.m\.)\b/i;
const SERVICES =
  /\b(?:we (?:offer|provide|specialise|specialize|do)|our services|services include|offering|we repair|we build|we design)\b[^.]{0,180}/i;
const PRICE =
  /(?:[$£€]\s?\d[\d,.]*|\b(?:from|starting at|only)\s?[$£€]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:usd|dollars?|aud|gbp|eur)\b)/i;
/** Global copy finds addresses in a page; the anchored one validates a single one. */
const EMAIL_ALL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const EMAIL_ONE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function digits(value: string): number {
  return (value.match(/\d/g) ?? []).length;
}

/**
 * Turn one page's evidence into at most `MAX_FACTS_PER_LEAD` facts.
 *
 * Each kind is taken at most once, except contacts (up to three addresses), and
 * everything is deduped and length-bounded. A page that yields nothing yields
 * an empty list — the analyst then uses the deterministic fallback rather than
 * being handed made-up context.
 */
export function extractFacts(evidence: EvidenceText[]): FactCandidate[] {
  const facts: FactCandidate[] = [];
  const seen = new Set<string>();
  const contacts = new Set<string>();

  const push = (kind: FactKind, raw: string) => {
    const value = clampValue(raw);
    if (value.length < 3) return;
    const key = `${kind}|${value.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    facts.push({ kind, value });
  };

  for (const item of evidence) {
    const text = clean([item.title, item.description, item.text].filter(Boolean).join(' \n '));
    if (!text) continue;

    if (!facts.some((fact) => fact.kind === 'phone')) {
      for (const match of text.matchAll(PHONE)) {
        const candidate = clean(match[0]);
        // A price like "1,200.00" can look like a number block; a phone is
        // 7–15 digits and never carries a currency symbol.
        if (digits(candidate) < 7 || digits(candidate) > 15) continue;
        if (/[$£€]/.test(candidate)) continue;
        push('phone', candidate);
        break;
      }
    }

    if (!facts.some((fact) => fact.kind === 'address')) {
      const match = text.match(ADDRESS);
      if (match) push('address', sentenceAround(text, match.index ?? 0, 160));
    }

    if (!facts.some((fact) => fact.kind === 'hours')) {
      const match = text.match(HOURS);
      if (match) push('hours', sentenceAround(text, match.index ?? 0, 180));
    }

    if (!facts.some((fact) => fact.kind === 'services')) {
      const match = text.match(SERVICES);
      if (match) push('services', sentenceAround(text, match.index ?? 0, 200));
    }

    if (!facts.some((fact) => fact.kind === 'price_signal')) {
      const match = text.match(PRICE);
      if (match) push('price_signal', sentenceAround(text, match.index ?? 0, 160));
    }

    if (!facts.some((fact) => fact.kind === 'about')) {
      const description = clean(item.description ?? '');
      if (description.length >= 40) push('about', description);
      else if (text.length >= 60) push('about', text.slice(0, 240));
    }

    const emails = [...(item.emails ?? []), ...(text.match(EMAIL_ALL) ?? [])];
    for (const raw of emails) {
      const email = clean(raw).toLowerCase();
      if (contacts.size >= 3 || contacts.has(email) || !EMAIL_ONE.test(email)) continue;
      contacts.add(email);
      push('contact', email);
    }

    if (facts.length >= MAX_FACTS_PER_LEAD) break;
  }

  return facts.slice(0, MAX_FACTS_PER_LEAD);
}

/* ------------------------------------------------------------ verdict guards */

/**
 * The schema the model answers against. `recommended_service_id` is an enum of
 * the owner's *enabled* catalogue ids, so a service that does not exist — or
 * one the owner switched off — fails validation inside the gateway and is
 * recorded as a validator failure in `ai_ledger`.
 */
export function analysisSchema(serviceIds: string[]): JsonSchema {
  return {
    type: 'object',
    properties: {
      recommended_service_id: { type: 'string', enum: [...serviceIds] },
      supporting_fact_ids: {
        type: 'array',
        items: { type: 'string', maxLength: 64 },
        maxItems: 6,
      },
      rationale: { type: 'string', maxLength: 400 },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      disqualify: { type: 'boolean' },
    },
    required: [
      'recommended_service_id',
      'supporting_fact_ids',
      'rationale',
      'confidence',
      'disqualify',
    ],
    additionalProperties: false,
  };
}

/** A price in a rationale would be a number the catalogue never agreed to. */
export function containsPrice(text: string): boolean {
  return /(?:[$£€]\s?\d|\b\d[\d,.]*\s?(?:usd|dollars?|cents|gbp|eur|aud)\b|\b(?:price|cost|fee|charge)\b[^.]{0,20}\d)/i.test(
    text,
  );
}

export const MIN_RATIONALE = 20;

export function validateAnalysis(
  value: unknown,
  context: { factIds: Set<string>; services: CatalogChoice[] },
): { ok: true; result: AnalysisResult } | { ok: false; violations: string[] } {
  const violations: string[] = [];
  const record = (value ?? {}) as Record<string, unknown>;

  const serviceId = typeof record.recommended_service_id === 'string'
    ? record.recommended_service_id
    : '';
  const service = context.services.find((entry) => entry.id === serviceId) ?? null;

  if (!service) violations.push('recommended_service_id is not an enabled service');

  const rawFacts = Array.isArray(record.supporting_fact_ids) ? record.supporting_fact_ids : [];
  const factIds = rawFacts
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (factIds.length === 0) violations.push('supporting_fact_ids is empty');

  for (const factId of factIds) {
    if (!context.factIds.has(factId)) {
      violations.push(`fact ${factId.slice(0, 12)} does not belong to this lead`);
    }
  }

  if (factIds.length > 6) violations.push('more than six supporting facts');

  const rationale = typeof record.rationale === 'string' ? clean(record.rationale) : '';

  if (rationale.length < MIN_RATIONALE) violations.push('rationale is too short');
  if (rationale.length > 400) violations.push('rationale is too long');
  if (containsPrice(rationale)) violations.push('rationale mentions a price');

  const confidence = Number(record.confidence);

  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    violations.push('confidence is outside 0–1');
  }

  if (typeof record.disqualify !== 'boolean') violations.push('disqualify is not a boolean');

  if (violations.length > 0 || !service) return { ok: false, violations };

  return {
    ok: true,
    result: {
      source: 'model',
      serviceId: service.id,
      serviceKey: service.key,
      serviceName: service.name,
      factIds: [...new Set(factIds)],
      rationale,
      confidence,
      disqualify: record.disqualify as boolean,
    },
  };
}

/**
 * What STERLING says when no model was used: the recommendation the
 * deterministic score already made, backed by the first few stored facts.
 * Identical inputs always produce identical output, and it never states a price.
 */
export function fallbackAnalysis(context: {
  facts: LeadFactRow[];
  services: CatalogChoice[];
  preferredKey: string | null;
  confidence: number;
}): AnalysisResult {
  const ordered = [...context.services].sort((left, right) => left.key.localeCompare(right.key));
  const service =
    (context.preferredKey
      ? ordered.find((entry) => entry.key === context.preferredKey)
      : undefined) ??
    ordered.find((entry) => entry.key === 'website_refresh') ??
    ordered[0] ??
    null;

  const useful = context.facts.filter((fact) =>
    fact.kind === 'services' || fact.kind === 'price_signal' || fact.kind === 'about'
  );
  const factIds = (useful.length > 0 ? useful : context.facts).slice(0, 3).map((fact) => fact.id);

  const confidence = Math.min(1, Math.max(0, Number.isFinite(context.confidence) ? context.confidence : 0));
  const basis = context.facts.length === 0
    ? 'no facts were stored for this lead'
    : `${context.facts.length} stored fact${context.facts.length === 1 ? '' : 's'}`;

  const rationale = clampValue(
    service
      ? `Deterministic fallback from the score, based on ${basis}: recommend ${service.name}. No model was used.`
      : `Deterministic fallback: ${basis}, and no service is enabled yet.`,
    400,
  );

  return {
    source: 'fallback',
    serviceId: service?.id ?? null,
    serviceKey: service?.key ?? null,
    serviceName: service?.name ?? null,
    factIds,
    rationale,
    confidence,
    disqualify: false,
  };
}
