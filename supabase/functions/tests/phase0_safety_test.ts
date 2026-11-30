import {
  appendComplianceFooter,
  complianceFooter,
  DEFAULT_GEOGRAPHY,
  deliverabilityBlockedReason,
  freshnessBlockedReason,
  geographyBlockedReason,
  sendBlockedReason,
  unsubscribeHeaders,
  type DeliverabilityState,
  type SendGateInput,
} from '../_shared/compliance.ts';

/**
 * Unit tests for the phase 0 safety baseline.
 *
 *   deno test supabase/functions/tests/phase0_safety_test.ts
 *
 * These exercise the rules the send gate applies, as pure functions, so a
 * refusal is proven without a provider key or a live database. The SQL in
 * `20261130120000_phase0_safety_baseline.sql` implements the same breaker rule
 * for the app's allowance panel.
 *
 * The roadmap's exit test, in its own words:
 *   a draft with no postal address cannot send;
 *   a stale-signal draft is rejected;
 *   a seeded bounce rate of 4% pauses sending.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const DAY = 86_400_000;

function gate(overrides: Partial<SendGateInput> = {}): SendGateInput {
  return {
    emailEnabled: true,
    autonomyMode: 'outreach',
    accountEnabled: true,
    accountVerified: true,
    suppressed: false,
    sentToday: 2,
    dailyCap: 20,
    sentThisWeek: 10,
    weeklyCap: 100,
    providerConfigured: true,
    senderName: 'Sam Owner',
    postalAddress: '1 High Street, Leeds LS1 1AA, United Kingdom',
    deliverability: { bounceRate: 0, bounces: 0, complaints: 0, samples: 40, windowDays: 30 },
    lastEvidenceAt: new Date(Date.now() - 2 * DAY).toISOString(),
    requiresFreshness: true,
    leadLocation: 'Leeds',
    geography: ['Leeds'],
    requiresGeography: true,
    ...overrides,
  };
}

Deno.test('a draft with no postal address cannot send', () => {
  const reason = sendBlockedReason(gate({ postalAddress: null }));
  assert(reason !== null, 'a missing postal address must block');
  assert(reason!.includes('postal address'), `reason should name the postal address: ${reason}`);

  const blank = sendBlockedReason(gate({ postalAddress: '   ' }));
  assert(blank !== null, 'a whitespace-only postal address must block');
});

Deno.test('a draft with no sender name cannot send', () => {
  const reason = sendBlockedReason(gate({ senderName: null }));
  assert(reason !== null, 'a missing sender name must block');
  assert(reason!.includes('sender name'), `reason should name the sender: ${reason}`);

  const blank = sendBlockedReason(gate({ senderName: '' }));
  assert(blank !== null, 'an empty sender name must block');
});

Deno.test('a complete gate allows the send', () => {
  assert(sendBlockedReason(gate()) === null, 'the baseline input must be allowed');
});

Deno.test('the footer is appended by code, once', () => {
  const body = 'Hi Sam,\n\nOne observation.\n\nSTOP line is here.';
  const identity = {
    companyName: 'Local Reach Workshop',
    senderName: 'Sam Owner',
    postalAddress: '1 High Street, Leeds LS1 1AA',
  };

  const once = appendComplianceFooter(body, identity);
  assert(once.includes('Sam Owner'), 'sender name present');
  assert(once.includes('1 High Street, Leeds LS1 1AA'), 'postal address present');

  const twice = appendComplianceFooter(once, identity);
  assert(twice === once, 'appending twice must not duplicate the footer');

  assert(complianceFooter({ senderName: 'Sam', postalAddress: '' }) === null, 'no partial footer');
});

Deno.test('the footer adds the STOP line when a body lacks it', () => {
  const body = 'Hi Sam,\n\nA short note.';
  const withFooter = appendComplianceFooter(body, {
    senderName: 'Sam Owner',
    postalAddress: '1 High Street, Leeds',
  });
  assert(/reply with the word stop/i.test(withFooter), 'STOP line added');
});

Deno.test('List-Unsubscribe is sent only for a real reply-to address', () => {
  const headers = unsubscribeHeaders('Owner@Example.com');
  assert(
    headers['List-Unsubscribe'] === '<mailto:owner@example.com?subject=unsubscribe>',
    'mailto header built',
  );
  assert(headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', 'one-click marker set');

  assert(Object.keys(unsubscribeHeaders(null)).length === 0, 'no address, no header');
  assert(Object.keys(unsubscribeHeaders('not-an-address')).length === 0, 'bad address, no header');
  assert(Object.keys(unsubscribeHeaders('  ')).length === 0, 'blank address, no header');
});

Deno.test('a stale-signal draft is rejected', () => {
  const stale = sendBlockedReason(
    gate({ lastEvidenceAt: new Date(Date.now() - 8 * DAY).toISOString() }),
  );
  assert(stale !== null, 'eight-day-old evidence must block');
  assert(stale!.includes('captured'), `reason should explain the age: ${stale}`);

  const fresh = sendBlockedReason(
    gate({ lastEvidenceAt: new Date(Date.now() - 6 * DAY).toISOString() }),
  );
  assert(fresh === null, 'six-day-old evidence is still fresh');
});

Deno.test('freshness does not apply to replies and follow-ups', () => {
  const reply = sendBlockedReason(
    gate({
      requiresFreshness: false,
      lastEvidenceAt: new Date(Date.now() - 90 * DAY).toISOString(),
    }),
  );
  assert(reply === null, 'a reply is not blocked by the age of a site check');
});

Deno.test('a draft with no capture time at all is rejected', () => {
  const reason = freshnessBlockedReason(null);
  assert(reason !== null, 'missing timestamp blocks');
  assert(freshnessBlockedReason(new Date().toISOString()) === null, 'a fresh capture passes');
});

Deno.test('a seeded bounce rate of 4% pauses sending', () => {
  const seeded: DeliverabilityState = {
    bounceRate: 0.04,
    bounces: 4,
    complaints: 0,
    samples: 100,
    windowDays: 30,
  };

  const reason = deliverabilityBlockedReason(seeded);
  assert(reason !== null, '4% must trip the breaker');
  assert(reason!.includes('4.0%'), `reason should show the rate: ${reason}`);

  assert(
    sendBlockedReason(gate({ deliverability: seeded })) !== null,
    'the send gate must refuse while the breaker is tripped',
  );
});

Deno.test('a 2% bounce rate does not pause sending', () => {
  const healthy: DeliverabilityState = {
    bounceRate: 0.02,
    bounces: 2,
    complaints: 0,
    samples: 100,
    windowDays: 30,
  };

  assert(deliverabilityBlockedReason(healthy) === null, '2% is under the limit');
  assert(sendBlockedReason(gate({ deliverability: healthy })) === null, 'the send is allowed');
});

Deno.test('one bounce in a handful of sends does not pause a new account', () => {
  const small: DeliverabilityState = {
    bounceRate: 0.2,
    bounces: 1,
    complaints: 0,
    samples: 5,
    windowDays: 30,
  };

  assert(deliverabilityBlockedReason(small) === null, 'the sample floor protects small volumes');

  const enough: DeliverabilityState = { ...small, samples: 10, bounceRate: 0.1 };
  assert(deliverabilityBlockedReason(enough) !== null, 'with ten sends the rate counts');
});

Deno.test('any spam complaint pauses sending', () => {
  const complaint: DeliverabilityState = {
    bounceRate: 0,
    bounces: 0,
    complaints: 1,
    samples: 100,
    windowDays: 30,
  };

  const reason = deliverabilityBlockedReason(complaint);
  assert(reason !== null, 'a complaint alone pauses sending');
  assert(reason!.includes('complaint'), `reason should name the complaint: ${reason}`);
});

Deno.test('cold email stays inside the configured areas', () => {
  assert(geographyBlockedReason('Leeds', ['Leeds']) === null, 'an inside lead passes');
  assert(geographyBlockedReason('Bradford', ['Leeds']) !== null, 'an outside lead is blocked');
  assert(geographyBlockedReason(null, ['Leeds']) !== null, 'a lead with no location is blocked');
  assert(geographyBlockedReason('', ['Leeds']) !== null, 'a blank location is blocked');
});

Deno.test('with no areas configured, only the United States is allowed', () => {
  assert(geographyBlockedReason('Austin, Texas', []) === null, 'a US lead passes');
  assert(geographyBlockedReason('New York, USA', null) === null, 'USA passes');
  assert(geographyBlockedReason('London, United Kingdom', []) !== null, 'a UK lead is blocked');
  assert(geographyBlockedReason('Moscow, Russia', []) !== null, 'a short code is matched as a word');
  assert(DEFAULT_GEOGRAPHY.includes('united states'), 'the default is explicit');
});

Deno.test('suppression is checked by the gate itself', () => {
  const reason = sendBlockedReason(gate({ suppressed: true }));
  assert(reason !== null, 'a suppressed address is blocked at send time');
  assert(reason!.includes('suppression'), `reason should name suppression: ${reason}`);
});

Deno.test('the existing gates still apply, in order', () => {
  assert(sendBlockedReason(gate({ providerConfigured: false })) !== null, 'no provider blocks');
  assert(sendBlockedReason(gate({ emailEnabled: false })) !== null, 'email off blocks');
  assert(sendBlockedReason(gate({ autonomyMode: 'paused' })) !== null, 'paused mode blocks');
  assert(sendBlockedReason(gate({ sentToday: 20 })) !== null, 'the daily cap blocks');
  assert(sendBlockedReason(gate({ sentThisWeek: 100 })) !== null, 'the weekly cap blocks');
});

Deno.test('a blocked send reports the compliance reason before the cap reason', () => {
  const reason = sendBlockedReason(gate({ postalAddress: null, sentToday: 99 }));
  assert(reason !== null, 'blocked');
  assert(reason!.includes('postal address'), 'the missing footer is reported first');
});
