import {
  analysisSchema,
  containsPrice,
  extractFacts,
  fallbackAnalysis,
  MAX_FACTS_PER_LEAD,
  shortHash,
  validateAnalysis,
  type CatalogChoice,
  type LeadFactRow,
} from '../_shared/facts.ts';
import { ANALYST_INSTRUCTION } from '../_shared/handlers/analyst.ts';

/**
 * Phase 4 rules, tested without a database and without a model.
 *
 * The interesting cases are the refusals: a fact id from another lead, a
 * service the owner switched off, a rationale carrying a price, an empty fact
 * list. Each one has to end in the deterministic fallback rather than a saved
 * verdict that looks like a model's.
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`Assertion failed: ${message}\n  actual:   ${a}\n  expected: ${b}`);
}

const catalog: CatalogChoice[] = [
  { id: 'svc-refresh', key: 'website_refresh', name: 'Website refresh' },
  { id: 'svc-booking', key: 'booking_system', name: 'Booking system' },
];

const facts: LeadFactRow[] = [
  { id: 'fact-1', kind: 'services', value: 'We repair bicycles and sell parts.' },
  { id: 'fact-2', kind: 'price_signal', value: 'Tune-ups from $45.' },
  { id: 'fact-3', kind: 'about', value: 'A small workshop in Leeds.' },
];

Deno.test('extractFacts reads a phone, address, hours, price and service line', () => {
  const extracted = extractFacts([
    {
      title: 'Leeds Bike Workshop',
      description: 'A small bicycle workshop in Leeds that repairs bikes and sells parts.',
      text:
        'Call 0113 496 0123 to book. We are open Mon–Fri 9am to 5.30pm. ' +
        'We repair bicycles of every kind and sell spare parts. ' +
        'Our services include brakes, gears and full servicing. ' +
        'Tune-ups from £45. Visit us at 12 Kirkstall Road, Leeds.',
      emails: ['hello@leedsbikeworkshop.co.uk'],
    },
  ]);

  const kinds = extracted.map((fact) => fact.kind);

  assert(kinds.includes('phone'), 'A phone number is extracted');
  assert(kinds.includes('hours'), 'Opening hours are extracted');
  assert(kinds.includes('address'), 'A street address is extracted');
  assert(kinds.includes('services'), 'A service line is extracted');
  assert(kinds.includes('price_signal'), 'A price signal is extracted');
  assert(kinds.includes('about'), 'About copy is extracted');
  assert(kinds.includes('contact'), 'A contact email is extracted');

  const phone = extracted.find((fact) => fact.kind === 'phone');
  assert(phone?.value.includes('0123') ?? false, 'The phone value is the number itself');
  assert(!extracted.some((fact) => fact.kind === 'price_signal' && /phone/i.test(fact.value)), 'Kinds do not leak');

  for (const fact of extracted) {
    assert(fact.value.length <= 400, 'Every value is length-bounded');
  }
});

Deno.test('extractFacts keeps one fact per kind and dedupes repeats', () => {
  const page = {
    title: 'Workshop',
    description: 'A bicycle workshop with two mechanics and a small shop front.',
    text: 'Call 0113 496 0123. Or call 0113 496 0123 again.',
  };

  const extracted = extractFacts([page, page]);
  const phones = extracted.filter((fact) => fact.kind === 'phone');

  assertEqual(phones.length, 1, 'The same phone on the same page is one fact');
  assert(extracted.length <= MAX_FACTS_PER_LEAD, 'The fact list is capped');
});

Deno.test('extractFacts returns nothing for empty evidence', () => {
  assertEqual(extractFacts([]), [], 'No evidence, no facts');
  assertEqual(extractFacts([{ text: '   ' }]), [], 'Blank text yields no facts');
});

Deno.test('extractFacts refuses to read a money block as a phone number', () => {
  const extracted = extractFacts([{ text: 'Our annual plan is £1,200.00 for twelve months.' }]);
  assertEqual(
    extracted.filter((fact) => fact.kind === 'phone').length,
    0,
    'A price is not a phone',
  );
});

Deno.test('the analysis schema only accepts the enabled catalogue ids', () => {
  const schema = analysisSchema(catalog.map((service) => service.id));

  if (schema.type !== 'object') throw new Error('The analysis schema must be an object');

  const properties = schema.properties.recommended_service_id;
  assertEqual(
    properties?.type === 'string' ? properties.enum : null,
    ['svc-refresh', 'svc-booking'],
    'Only enabled ids are allowed',
  );
  assertEqual(schema.additionalProperties, false, 'No extra fields');
  assertEqual(
    [...(schema.required ?? [])].sort(),
    ['confidence', 'disqualify', 'rationale', 'recommended_service_id', 'supporting_fact_ids'],
    'Every field is required',
  );
});

Deno.test('validateAnalysis accepts a verdict built only from this lead facts', () => {
  const checked = validateAnalysis(
    {
      recommended_service_id: 'svc-refresh',
      supporting_fact_ids: ['fact-1', 'fact-3'],
      rationale: 'The page describes services and a location, so a refreshed site fits the offer.',
      confidence: 0.72,
      disqualify: false,
    },
    { factIds: new Set(facts.map((fact) => fact.id)), services: catalog },
  );

  assert(checked.ok, 'A clean verdict passes');
  if (!checked.ok) return;

  assertEqual(checked.result.source, 'model', 'The source records that a model answered');
  assertEqual(checked.result.serviceKey, 'website_refresh', 'The catalogue key is resolved');
  assertEqual(checked.result.factIds, ['fact-1', 'fact-3'], 'The cited facts are kept');
});

Deno.test('validateAnalysis rejects a fact id that belongs to another lead', () => {
  const checked = validateAnalysis(
    {
      recommended_service_id: 'svc-refresh',
      supporting_fact_ids: ['fact-1', 'fact-from-another-lead'],
      rationale: 'The stored facts describe services and a location that fit the offer.',
      confidence: 0.6,
      disqualify: false,
    },
    { factIds: new Set(facts.map((fact) => fact.id)), services: catalog },
  );

  assert(!checked.ok, 'A foreign fact id is refused');
  if (checked.ok) return;
  assert(
    checked.violations.some((violation) => violation.includes('does not belong')),
    'The violation names the foreign fact',
  );
});

Deno.test('validateAnalysis rejects a service that is not enabled', () => {
  const checked = validateAnalysis(
    {
      recommended_service_id: 'svc-not-in-catalogue',
      supporting_fact_ids: ['fact-1'],
      rationale: 'The stored facts describe services that fit a booking system for this shop.',
      confidence: 0.6,
      disqualify: false,
    },
    { factIds: new Set(facts.map((fact) => fact.id)), services: catalog },
  );

  assert(!checked.ok, 'An unknown service is refused');
  if (checked.ok) return;
  assert(
    checked.violations.some((violation) => violation.includes('not an enabled service')),
    'The violation names the service',
  );
});

Deno.test('validateAnalysis rejects a rationale that states a price', () => {
  const checked = validateAnalysis(
    {
      recommended_service_id: 'svc-refresh',
      supporting_fact_ids: ['fact-2'],
      rationale: 'The current site has no prices, so a £450 refresh would pay for itself.',
      confidence: 0.7,
      disqualify: false,
    },
    { factIds: new Set(facts.map((fact) => fact.id)), services: catalog },
  );

  assert(!checked.ok, 'A price in the rationale is refused');
  if (checked.ok) return;
  assert(
    checked.violations.includes('rationale mentions a price'),
    'The violation is the price',
  );
});

Deno.test('validateAnalysis rejects an empty fact list, a stub rationale and a bad confidence', () => {
  const checked = validateAnalysis(
    {
      recommended_service_id: 'svc-refresh',
      supporting_fact_ids: [],
      rationale: 'Fits.',
      confidence: 4,
      disqualify: 'no',
    },
    { factIds: new Set(facts.map((fact) => fact.id)), services: catalog },
  );

  assert(!checked.ok, 'The answer is refused');
  if (checked.ok) return;

  assert(checked.violations.includes('supporting_fact_ids is empty'), 'Empty facts are named');
  assert(checked.violations.includes('rationale is too short'), 'The stub rationale is named');
  assert(checked.violations.includes('confidence is outside 0–1'), 'The bad confidence is named');
  assert(checked.violations.includes('disqualify is not a boolean'), 'The wrong type is named');
});

Deno.test('validateAnalysis keeps a disqualify verdict', () => {
  const checked = validateAnalysis(
    {
      recommended_service_id: 'svc-refresh',
      supporting_fact_ids: ['fact-1'],
      rationale: 'The page says the workshop closed in 2024, so there is nothing to sell here.',
      confidence: 0.9,
      disqualify: true,
    },
    { factIds: new Set(facts.map((fact) => fact.id)), services: catalog },
  );

  assert(checked.ok, 'A disqualify verdict is a valid verdict');
  if (!checked.ok) return;
  assertEqual(checked.result.disqualify, true, 'The flag survives');
});

Deno.test('containsPrice sees money written several ways', () => {
  assert(containsPrice('about £20'), 'A symbol and a number');
  assert(containsPrice('it costs 4500 cents'), 'A bare amount with a unit');
  assert(containsPrice('the fee is 45'), 'The word fee followed by a number');
  assert(!containsPrice('the site is dated and the hours are missing'), 'No money at all');
});

Deno.test('fallbackAnalysis follows the score recommendation and cites stored facts', () => {
  const result = fallbackAnalysis({
    facts,
    services: catalog,
    preferredKey: 'booking_system',
    confidence: 0.68,
  });

  assertEqual(result.source, 'fallback', 'The source says fallback');
  assertEqual(result.serviceKey, 'booking_system', 'The scored recommendation is honoured');
  assertEqual(result.disqualify, false, 'A fallback never disqualifies on its own');
  assert(result.factIds.length > 0, 'It cites facts');
  assert(result.factIds.length <= 3, 'It cites at most three');
  assert(!containsPrice(result.rationale), 'It never states a price');
  assertEqual(result.confidence, 0.68, 'The score confidence is carried');
});

Deno.test('fallbackAnalysis is deterministic and prefers an enabled service', () => {
  const first = fallbackAnalysis({
    facts,
    services: [catalog[1], catalog[0]],
    preferredKey: 'key_that_is_not_enabled',
    confidence: 0.4,
  });
  const second = fallbackAnalysis({
    facts,
    services: [catalog[0], catalog[1]],
    preferredKey: 'key_that_is_not_enabled',
    confidence: 0.4,
  });

  assertEqual(first, second, 'Input order does not change the verdict');
  assertEqual(first.serviceKey, 'website_refresh', 'The known default is chosen when the score key is gone');
});

Deno.test('fallbackAnalysis survives having no facts at all', () => {
  const result = fallbackAnalysis({
    facts: [],
    services: catalog,
    preferredKey: null,
    confidence: 0.2,
  });

  assertEqual(result.factIds, [], 'It cites nothing it does not have');
  assert(result.rationale.includes('no facts were stored'), 'It says why the verdict is thin');
  assertEqual(result.confidence, 0.2, 'The confidence stays low');
});

Deno.test('fallbackAnalysis never states a price, even when the facts carry one', () => {
  const result = fallbackAnalysis({
    facts: [{ id: 'fact-2', kind: 'price_signal', value: 'Tune-ups from £45.' }],
    services: catalog,
    preferredKey: null,
    confidence: 0.5,
  });

  assert(!result.rationale.includes('45'), 'The price from the fact is not repeated');
  assert(!containsPrice(result.rationale), 'No price reaches the rationale');
});

Deno.test('the instruction forbids prices and invention, and the hash is stable', () => {
  assert(ANALYST_INSTRUCTION.includes('never mention a price'), 'The instruction bans prices');
  assert(ANALYST_INSTRUCTION.includes('never invent a fact'), 'The instruction bans invention');
  assert(ANALYST_INSTRUCTION.includes('exactly these five fields'), 'The field list is fixed');
  assertEqual(shortHash('same input'), shortHash('same input'), 'The hash is stable');
  assert(shortHash('a') !== shortHash('b'), 'Different input, different hash');
});
