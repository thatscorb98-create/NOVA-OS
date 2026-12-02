import { createToolRegistry } from '../_shared/tools/registry.ts';
import {
  APPROVAL_RISKS,
  MAX_BLOCKED_ATTEMPTS,
  outcomePromiseIn,
  RULES,
  RULES_DATE,
  RULES_VERSION,
  rulesPrompt,
  shouldAskForHelp,
  type RuleId,
} from '../_shared/tools/rules.ts';
import type { Tool, ToolContext } from '../_shared/tools/types.ts';

/**
 * Phase 0, step 5 tests — the company rulebook.
 *
 *   deno test --allow-env --allow-read supabase/functions/tests/rules_test.ts
 *
 * Offline. The `--allow-read` is for exactly one thing: reading `rules.md` so a
 * rule cannot be reworded in the Markdown and left alone in code, or the other
 * way round. Nothing here contacts a provider or a database.
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

async function rulebook(): Promise<string> {
  return await Deno.readTextFile(new URL('../../../rules.md', import.meta.url));
}

function approvedCtx(tool: string): ToolContext {
  return { ownerId: 'owner-1', approval: { id: 'approval-1', tool } };
}

function sendTool(overrides: Partial<Tool> = {}): Tool {
  return {
    name: 'send_message',
    description: 'Send one message to one external address, for rule tests only.',
    risk: 'external_send',
    idempotent: false,
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'body'],
      additionalProperties: false,
    },
    run: async () => ({ ok: true, output: { sent: true } }),
    ...overrides,
  };
}

function spendTool(overrides: Partial<Tool> = {}): Tool {
  return {
    name: 'buy_credit',
    description: 'Spend money on a credit pack, for rule tests only.',
    risk: 'spend',
    idempotent: false,
    inputSchema: {
      type: 'object',
      properties: { pack: { type: 'string' } },
      required: ['pack'],
      additionalProperties: false,
    },
    run: async () => ({ ok: true, output: { bought: true } }),
    ...overrides,
  };
}

function readTool(overrides: Partial<Tool> = {}): Tool {
  return {
    name: 'save_note',
    description: 'Store a note in company memory, for rule tests only.',
    risk: 'read',
    idempotent: true,
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string' } },
      required: ['note'],
      additionalProperties: false,
    },
    run: async () => ({ ok: true, output: { stored: true } }),
    ...overrides,
  };
}

function ran(tool: Tool): { tool: Tool; calls: number } {
  const tracker = { tool, calls: 0 };
  tool.run = async () => {
    tracker.calls += 1;
    return { ok: true, output: { ran: true } };
  };
  return tracker;
}

// --- the document and the data stay in step ---------------------------------

Deno.test('rules.md carries the same version as the code', async () => {
  const markdown = await rulebook();
  assert(markdown.includes(`Version: ${RULES_VERSION}`), `rules.md must say Version: ${RULES_VERSION}`);
  assert(markdown.includes(RULES_DATE), `rules.md must carry ${RULES_DATE}`);
});

Deno.test('every rule in code appears word for word in rules.md', async () => {
  const markdown = await rulebook();

  for (const rule of RULES) {
    assert(rule.text.length > 20, `rule ${rule.id} has real wording`);
    assert(markdown.includes(rule.text), `rules.md is missing the ${rule.id} wording: ${rule.text}`);
    assert(rule.enforcedBy.length > 20, `rule ${rule.id} names where the code refuses it`);
  }
});

Deno.test('the five rules are all present, once each', async () => {
  const ids: RuleId[] = RULES.map((rule) => rule.id);
  assert(RULES.length === 5, `the roadmap names five rules, found ${RULES.length}`);
  assert(new Set(ids).size === RULES.length, 'no rule is listed twice');
  assert(
    ids.join(',') === 'spend,external_send,secrets,outcomes,stuck',
    `the ids are the roadmap's order, got ${ids.join(',')}`,
  );
});

Deno.test('the prompt block carries every rule and forbids workarounds', () => {
  const prompt = rulesPrompt();

  for (const rule of RULES) {
    assert(prompt.includes(rule.text), `the prompt is missing ${rule.id}`);
    assert(prompt.includes(`[${rule.id}]`), `the prompt is missing the ${rule.id} tag`);
  }
  assert(prompt.includes('stop and ask the owner'), 'the prompt says what to do when a rule blocks');
  assert(prompt.includes(`v${RULES_VERSION}`), 'the prompt names the rulebook version');
});

// --- rule 1 and 2: spend and send always need an approval -------------------

Deno.test('the approval classes are exactly spend and external_send', () => {
  assert(APPROVAL_RISKS.has('spend'), 'spend is approval-only');
  assert(APPROVAL_RISKS.has('external_send'), 'external_send is approval-only');
  assert(!APPROVAL_RISKS.has('write'), 'a write does not need an approval');
  assert(!APPROVAL_RISKS.has('read'), 'a read does not need an approval');
});

Deno.test('an approved send runs, and an unapproved one does not', async () => {
  const registry = createToolRegistry();
  const tracker = ran(sendTool());
  registry.register(tracker.tool);

  const refused = await registry.run('send_message', { to: 'sam@example.test', body: 'Hi Sam.' }, { ownerId: 'owner-1' });
  assert(!refused.ok && `${refused.error}`.includes('approval required'), 'no approval, no send');
  assert(tracker.calls === 0, 'the tool never ran');

  const allowed = await registry.run(
    'send_message',
    { to: 'sam@example.test', body: 'Hi Sam.' },
    approvedCtx('send_message'),
  );
  assert(allowed.ok, `an approved send runs: ${allowed.error ?? ''}`);
  assert(tracker.calls === 1, 'the tool ran once');
});

Deno.test('an approval cannot be reused for a different tool', async () => {
  const registry = createToolRegistry();
  const tracker = ran(spendTool());
  registry.register(tracker.tool);

  const result = await registry.run('buy_credit', { pack: 'ten' }, approvedCtx('send_message'));
  assert(!result.ok && `${result.error}`.includes('approval required'), 'the approval names another tool');
  assert(tracker.calls === 0, 'the spend did not happen');
});

// --- rule 3: no secrets in an outbound call ---------------------------------

Deno.test('a card number in an approved send is refused, and the tool never runs', async () => {
  const registry = createToolRegistry();
  const tracker = ran(sendTool());
  registry.register(tracker.tool);

  const result = await registry.run(
    'send_message',
    { to: 'supplier@example.test', body: 'Card 4111 1111 1111 1111 expires 04/29' },
    approvedCtx('send_message'),
  );

  assert(!result.ok, 'the call is refused even though it was approved');
  assert(`${result.error}`.includes('rules.md refuses this call'), `the refusal cites the rules: ${result.error}`);
  assert(`${result.error}`.includes('a card number'), 'the refusal names what it found');
  assert(!`${result.error}`.includes('4111'), 'the refusal never repeats the number it refused');
  assert(tracker.calls === 0, 'the tool never ran');
});

Deno.test('a password, a security code and a national id are refused too', async () => {
  const cases = [
    { body: 'login password: hunter2 please use it', label: 'a password' },
    { body: 'the card cvv: 123 is on file', label: 'a card security code' },
    { body: 'their ssn 123-45-6789 is attached', label: 'a government id' },
  ];

  for (const item of cases) {
    const registry = createToolRegistry([sendTool()]);
    const result = await registry.run(
      'send_message',
      { to: 'sam@example.test', body: item.body },
      approvedCtx('send_message'),
    );
    assert(!result.ok && `${result.error}`.includes(item.label), `${item.label} must be refused: ${result.error}`);
  }
});

Deno.test('a spend carries no secrets either', async () => {
  const registry = createToolRegistry([spendTool()]);
  const result = await registry.run(
    'buy_credit',
    { pack: 'card 5500 0000 0000 0004' },
    approvedCtx('buy_credit'),
  );
  assert(!result.ok && `${result.error}`.includes('a card number'), 'a spend input is scanned');
});

Deno.test('an ordinary record is not mistaken for a secret', async () => {
  const registry = createToolRegistry([readTool()]);
  const result = await registry.run(
    'save_note',
    { note: 'Acme Dental, 12 High Street, phone 0113 496 0000, order 1234567890123' },
    { ownerId: 'owner-1' },
  );
  assert(result.ok, `a note with a phone number and a long order number passes: ${result.error ?? ''}`);
});

// --- rule 4: fixed scope, no promised outcomes ------------------------------

Deno.test('an approved send that promises a ranking or revenue is refused', async () => {
  const cases = ['We guarantee you the #1 spot on Google.', 'We will get you to number one in Leeds.', 'This will double your revenue.'];
  const registry = createToolRegistry([sendTool()]);

  for (const body of cases) {
    const result = await registry.run(
      'send_message',
      { to: 'sam@example.test', body },
      approvedCtx('send_message'),
    );
    assert(!result.ok && `${result.error}`.includes('promises an outcome'), `must refuse: ${body}`);
  }
});

Deno.test('a fixed-scope send passes', async () => {
  const registry = createToolRegistry([sendTool()]);
  const result = await registry.run(
    'send_message',
    { to: 'sam@example.test', body: 'We will rebuild the booking page for a fixed 900 pounds. No promises about ranking.' },
    approvedCtx('send_message'),
  );
  assert(result.ok, `a fixed-scope offer is allowed: ${result.error ?? ''}`);
});

Deno.test('the promise detector reports the phrase it matched', () => {
  assert(outcomePromiseIn({ body: 'a guaranteed result' }) === 'guaranteed result', 'returns the match');
  assert(outcomePromiseIn({ body: 'a fixed price for a fixed scope' }) === null, 'clean copy is clean');
  assert(outcomePromiseIn({ body: ['ok', { nested: 'top place on google' }] }) !== null, 'nested text is scanned');
});

// --- rule 5: ask after two blocks -------------------------------------------

Deno.test('the agent asks for help from the second failure of a step', () => {
  assert(MAX_BLOCKED_ATTEMPTS === 2, 'the roadmap says twice');
  assert(!shouldAskForHelp(0), 'not blocked yet');
  assert(!shouldAskForHelp(1), 'one failure is a retry');
  assert(shouldAskForHelp(2), 'twice is where it asks');
  assert(shouldAskForHelp(5), 'and stays true after that');
});

// --- honest copy is not a violation ----------------------------------------

Deno.test('honest copy and long order numbers pass the secret filter', async () => {
  const bodies = [
    'Your order 1234567890123 is ready to collect.',
    'Forgot your password? Reset it at https://acme.example/login.',
    'Our national insurance number policy is on page 4 of the handbook.',
  ];

  for (const body of bodies) {
    const registry = createToolRegistry([sendTool()]);
    const result = await registry.run(
      'send_message',
      { to: 'sam@example.test', body },
      approvedCtx('send_message'),
    );
    assert(result.ok, `honest copy must pass: ${body} -> ${result.error ?? ''}`);
  }
});

Deno.test('a negated sentence is not a promised outcome', async () => {
  const bodies = [
    'We cannot guarantee a ranking; the rebuild is a fixed price.',
    'There is no guaranteed #1 spot, and we will not claim one.',
    'We promise a fixed price and a delivery date.',
  ];

  for (const body of bodies) {
    const registry = createToolRegistry([sendTool()]);
    const result = await registry.run(
      'send_message',
      { to: 'sam@example.test', body },
      approvedCtx('send_message'),
    );
    assert(result.ok, `honest copy must pass: ${body} -> ${result.error ?? ''}`);
  }

  assert(outcomePromiseIn({ body: "we won't double your revenue" }) === null, 'a negation is not a promise');
  assert(outcomePromiseIn({ body: 'no guaranteed ranking' }) === null, 'a negation is not a promise');
});

Deno.test('an idempotent spend tool still needs an approval', async () => {
  const registry = createToolRegistry([spendTool({ idempotent: true })]);
  const result = await registry.run('buy_credit', { pack: 'ten' }, { ownerId: 'owner-1' });
  assert(!result.ok && `${result.error}`.includes('approval required'), 'idempotency does not skip the gate');
});

Deno.test('rules.md claims only the checks the registry performs', async () => {
  const markdown = await rulebook();
  assert(!markdown.includes('cannot be registered as idempotent'), 'the registry has no such registration check');
  assert(!markdown.includes('TRUST_LADDER_ENABLED'), 'nothing reads such a flag');

  const spend = RULES.find((rule) => rule.id === 'spend');
  assert(spend !== undefined && !/idempotent/i.test(spend.enforcedBy), 'the rule must not claim a check that does not exist');
});
