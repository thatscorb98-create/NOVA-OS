import { verifyBusinessPage, type VerificationInput } from '../_shared/handlers/verification.ts';

/**
 * Unit tests for SENTINEL lead verification.
 *
 *   deno test supabase/functions/tests/verification_test.ts
 *
 * The rule the owner reported: some "leads" are just websites with an email on
 * them. A directory page, a listicle, a parked domain and a thin page must all
 * be rejected; a page that names the business and shows real business detail
 * must pass; an unreadable page must never pass.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function input(overrides: Partial<VerificationInput> = {}): VerificationInput {
  return {
    businessName: 'Leeds Dental Practice',
    title: 'Leeds Dental Practice | Family Dentist in Leeds',
    description: 'Gentle family dentistry in Leeds, with check-ups, hygiene and emergency appointments.',
    text: [
      'Leeds Dental Practice has looked after families in Leeds for over twenty years.',
      'Our services include check-ups, hygiene appointments and emergency care.',
      'We are open Monday to Friday from 8am to 6pm at 14 Kirkstall Road, Leeds LS1 4AB.',
      'Call us on 0113 245 6789 or email hello@leedsdental.test.',
      'Prices start from £45 for a check-up.',
    ].join(' '),
    emails: ['hello@leedsdental.test'],
    wordCount: 260,
    httpStatus: 200,
    domain: 'leedsdental.test',
    ...overrides,
  };
}

Deno.test('a real business page is verified with its evidence', () => {
  const result = verifyBusinessPage(input());
  assert(result.verified === true, `expected verified, got ${result.verified}: ${result.reason}`);
  assert(result.signals.phone && result.signals.services, 'phone and services observed');
  assert(result.business_signals >= 3, `expected several signals, got ${result.business_signals}`);
});

Deno.test('a directory or listicle is rejected even with a phone number', () => {
  const result = verifyBusinessPage(
    input({
      businessName: 'Best Plumbers',
      title: 'Top 10 Best Plumbers in Leeds (2026)',
      description: 'A hand-picked list of the best plumbers in Leeds, updated for 2026.',
      text: 'Here are the best plumbers in Leeds. Call 0113 245 6789 for any of them. Prices vary.',
    }),
  );
  assert(result.verified === false, 'a listicle is not a lead');
  assert(/directory|blog|listicle/i.test(result.reason), `reason: ${result.reason}`);
});

Deno.test('a parked or for-sale domain is rejected', () => {
  const result = verifyBusinessPage(
    input({ title: 'leedsdental.test', text: 'This domain is for sale. Buy this domain today.', wordCount: 30 }),
  );
  assert(result.verified === false, 'a parked domain is not a business');
  assert(/parked|for-sale/i.test(result.reason), `reason: ${result.reason}`);
});

Deno.test('a thin page with only an email is rejected', () => {
  const result = verifyBusinessPage(
    input({
      title: 'Home',
      description: 'Welcome',
      text: 'Email us at info@example.test',
      emails: ['info@example.test'],
      wordCount: 40,
    }),
  );
  assert(result.verified === false, 'a thin page must not pass');
  assert(/too little|No business evidence/i.test(result.reason), `reason: ${result.reason}`);
});

Deno.test('an unreadable page is neither verified nor rejected', () => {
  const result = verifyBusinessPage(null, 'The site could not be read: timeout');
  assert(result.verified === null, 'unknown stays unknown');
  assert(/could not be read/i.test(result.reason), `reason: ${result.reason}`);
});
