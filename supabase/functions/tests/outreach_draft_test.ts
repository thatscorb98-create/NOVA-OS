import { echoDraftEmail } from '../_shared/handlers/outreach.ts';
import type { JobContext } from '../_shared/jobs.ts';

/**
 * `echo.draft_email`'s phase 5 wiring, at the handler boundary.
 *
 * `copy_test.ts` proves the guard. This file proves the plumbing: the arm from
 * `outreach_variant()` is written to the row, citations reach
 * `outreach_messages.citations`, and every reason the template was used instead
 * — template arm, kill switch, missing facts, a model answer the guard refuses —
 * lands in `fallback_reason`. The database is an in-memory stand-in and the
 * model is a stubbed `fetch`, so nothing here needs a project, a key or a
 * network.
 */

type Row = Record<string, unknown>;

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`Assertion failed: ${message}\n  actual:   ${a}\n  expected: ${b}`);
}

class FakeQuery {
  private filters: [string, unknown[]][] = [];
  private cap: number | null = null;
  private pending: Row | null = null;

  constructor(private db: FakeAdmin, private table: string) {}

  select(_columns?: string): this {
    return this;
  }

  insert(row: Row): this {
    this.pending = row;
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filters.push([column, [value]]);
    return this;
  }

  in(column: string, values: unknown[]): this {
    this.filters.push([column, values]);
    return this;
  }

  order(_column?: string, _options?: unknown): this {
    return this;
  }

  limit(count: number): this {
    this.cap = count;
    return this;
  }

  private rows(): Row[] {
    const rows = (this.db.tables[this.table] ?? []).filter((row) =>
      this.filters.every(([column, values]) => values.includes(row[column] ?? null))
    );
    return this.cap === null ? rows : rows.slice(0, this.cap);
  }

  async maybeSingle(): Promise<{ data: Row | null; error: null }> {
    return { data: this.rows()[0] ?? null, error: null };
  }

  async single(): Promise<{ data: Row | null; error: null }> {
    if (!this.pending) return { data: this.rows()[0] ?? null, error: null };

    const id = `message-${this.db.inserts.length + 1}`;
    const stored: Row = { ...this.pending, id };
    this.db.inserts.push({ table: this.table, row: stored });
    this.db.tables[this.table] = [...(this.db.tables[this.table] ?? []), stored];
    return { data: { id, subject: stored.subject ?? null }, error: null };
  }

  then(
    onFulfilled?: (value: { data: Row[]; error: null }) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown> {
    return Promise.resolve({ data: this.rows(), error: null }).then(onFulfilled, onRejected);
  }
}

class FakeAdmin {
  tables: Record<string, Row[]> = {};
  inserts: { table: string; row: Row }[] = [];
  rpcs: { name: string; args: Row }[] = [];
  arm: 'template' | 'llm' = 'template';

  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }

  async rpc(name: string, args: Row = {}): Promise<{ data: unknown; error: null }> {
    this.rpcs.push({ name, args });

    if (name === 'outreach_variant') return { data: this.arm, error: null };
    if (name === 'is_email_suppressed') return { data: false, error: null };
    if (name === 'ai_reserve') {
      return { data: { ok: true, ledgerId: 'ledger-1', cents: 2, remainingCents: 100 }, error: null };
    }
    return { data: null, error: null };
  }

  lastInsert(): Row {
    const record = this.inserts[this.inserts.length - 1];
    if (!record) throw new Error('Assertion failed: no row was inserted');
    return record.row;
  }

  reserveCalls(): Row[] {
    return this.rpcs.filter((call) => call.name === 'ai_reserve').map((call) => call.args);
  }
}

function baseTables(): Record<string, Row[]> {
  return {
    business_settings: [{
      owner_id: 'owner-1',
      autonomy_mode: 'supervised',
      email_enabled: false,
      daily_email_cap: 20,
      company_name: 'Local Reach Workshop',
      auto_send_outreach: false,
      sender_name: 'Dana Whitfield',
      postal_address: '1 Congress Ave, Austin, TX 78701',
      reply_to: 'dana@localreach.example',
      geography: ['US'],
      ai_enabled: true,
    }],
    leads: [{
      id: 'lead-1',
      owner_id: 'owner-1',
      business_name: 'Bluebird Bicycles',
      website: 'https://bluebird.example',
      location: 'Austin, TX',
      status: 'researched',
      score: 70,
      score_breakdown: { reasons: ['The homepage carries thin or incomplete copy.'] },
      recommended_service_key: 'website_refresh',
      recommended_service: 'Website refresh',
      is_test: false,
    }],
    contacts: [{
      id: 'contact-1',
      owner_id: 'owner-1',
      lead_id: 'lead-1',
      name: 'Dana Whitfield',
      email: 'Dana@Bluebird.example',
      email_normalized: 'dana@bluebird.example',
      opted_out: false,
      created_at: '2026-11-01T00:00:00Z',
    }],
    deals: [],
    outreach_messages: [],
    service_catalog: [{
      owner_id: 'owner-1',
      key: 'website_refresh',
      name: 'Website refresh',
      price_cents: 45000,
      delivery_days: 7,
      enabled: true,
    }],
    lead_facts: [
      {
        id: 'fact-1',
        owner_id: 'owner-1',
        lead_id: 'lead-1',
        kind: 'services',
        value: 'We take bookings by phone during shop hours.',
        fetched_at: '2026-11-01T00:00:00Z',
      },
      {
        id: 'fact-2',
        owner_id: 'owner-1',
        lead_id: 'lead-1',
        kind: 'phone',
        value: 'Call (512) 555-0142',
        fetched_at: '2026-11-02T00:00:00Z',
      },
    ],
  };
}

function modelAnswer(overrides: Row = {}): Row {
  return {
    opener: 'I saw that Bluebird Bicycles still takes every booking over the phone.',
    opener_fact_ids: ['fact-1'],
    value: 'The number on the site could sit next to a short form instead of only a phone.',
    value_fact_ids: ['fact-2'],
    ...overrides,
  };
}

/** Answer the next chat completion with `answer`, and put the environment back. */
async function withModelAnswer<T>(answer: Row, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const body = {
    model: 'stub-model',
    choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }],
    usage: { prompt_tokens: 400, completion_tokens: 60 },
  };

  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
    )) as typeof fetch;
  Deno.env.set('NIM_API_KEY', 'stub-key-for-tests');

  try {
    return await run();
  } finally {
    globalThis.fetch = original;
    Deno.env.delete('NIM_API_KEY');
  }
}

function draftAdmin(overrides: { arm?: 'template' | 'llm'; aiEnabled?: boolean; facts?: Row[] } = {}) {
  const admin = new FakeAdmin();
  admin.tables = baseTables();
  admin.arm = overrides.arm ?? 'template';

  if (overrides.aiEnabled === false) {
    admin.tables.business_settings = [
      { ...(admin.tables.business_settings[0] as Row), ai_enabled: false },
    ];
  }
  if (overrides.facts) admin.tables.lead_facts = overrides.facts;

  return admin;
}

function context(admin: FakeAdmin): JobContext {
  return {
    job: {
      id: 'job-1',
      owner_id: 'owner-1',
      kind: 'echo.draft_email',
      payload: { leadId: 'lead-1' },
      attempts: 1,
      max_attempts: 3,
      checkpoint: {},
    },
    admin: admin as unknown as JobContext['admin'],
    log: () => Promise.resolve(),
    checkpoint: () => Promise.resolve(),
  };
}

Deno.test('the llm arm stores the model sentences with their fact citations', async () => {
  const admin = draftAdmin({ arm: 'llm' });

  const result = await withModelAnswer(modelAnswer(), () => echoDraftEmail(context(admin)));

  const row = admin.lastInsert();
  assertEqual(
    row.variant,
    'llm',
    `the row records the arm the model answered in (reason: ${String(row.fallback_reason)})`,
  );
  assertEqual(row.citations, { opener: ['fact-1'], value: ['fact-2'] }, 'each sentence carries its facts');
  assertEqual(row.fallback_reason, null, 'a model draft has no fallback reason');

  const body = String(row.body);
  assert(body.includes('Hi Dana,'), 'the greeting is assembled in code');
  assert(body.includes('$450'), 'the price comes from the catalogue, not the model');
  assert(body.includes('about 7 days'), 'the delivery window comes from the catalogue');
  assert(body.includes('reply with the word STOP'), 'the STOP line is always present');

  assertEqual(row.to_email, 'dana@bluebird.example', 'the normalised address is stored');
  assertEqual(row.status, 'draft', 'nothing is approved by drafting');
  assertEqual(row.is_test, false, 'the lead, not the handler, decides the test flag');
  assertEqual(
    result,
    { messageId: 'message-1', subject: row.subject, variant: 'llm', status: 'draft', sent: false },
    'the handler reports what it stored and that it sent nothing',
  );

  const armCall = admin.rpcs.find((call) => call.name === 'outreach_variant');
  assertEqual(armCall?.args.p_lead_id, 'lead-1', 'the arm is asked for this lead');

  const reserves = admin.reserveCalls();
  assertEqual(reserves.length, 1, 'one reservation, one model call');
  assertEqual(reserves[0]?.p_purpose, 'outreach_copy', 'the ledger sees the copy purpose');
  assertEqual(
    reserves[0]?.p_input_fact_ids,
    ['fact-1', 'fact-2'],
    "only this lead's facts are sent and recorded",
  );

  const settle = admin.rpcs.find((call) => call.name === 'ai_settle');
  assertEqual(settle?.args.p_validator, 'pass', 'the schema-level answer settled as a pass');
});

Deno.test('a model answer that breaks a copy rule is stored as the template with the reason', async () => {
  const admin = draftAdmin({ arm: 'llm' });
  const answer = modelAnswer({ value: 'A refresh like this normally costs $99 for a shop your size.' });

  await withModelAnswer(answer, () => echoDraftEmail(context(admin)));

  const row = admin.lastInsert();
  assertEqual(row.variant, 'template', 'the guarded draft is what gets stored');
  assertEqual(row.citations, null, 'a template draft cites nothing');
  assertEqual(row.fallback_reason, 'value mentions currency', 'the broken rule is recorded verbatim');
  assert(!String(row.body).includes('$99'), 'the rejected sentence never reaches the stored body');

  const settle = admin.rpcs.find((call) => call.name === 'ai_settle');
  assertEqual(
    settle?.args.p_validator,
    'pass',
    'the gateway accepted the JSON; the copy guard is what refused it',
  );
});

Deno.test('the template arm records the arm and cites nothing', async () => {
  const admin = draftAdmin({ arm: 'template' });

  await echoDraftEmail(context(admin));

  const row = admin.lastInsert();
  assertEqual(row.variant, 'template', 'the row records the template arm');
  assertEqual(row.citations, null, 'no citations on the template arm');
  assertEqual(
    row.fallback_reason,
    'template arm of the copy test',
    'the reason says this was the arm, not a failure',
  );
  assertEqual(admin.reserveCalls().length, 0, 'the template arm never reserves model budget');
});

Deno.test('the llm arm with the gateway off falls back and says so', async () => {
  const admin = draftAdmin({ arm: 'llm', aiEnabled: false });

  await echoDraftEmail(context(admin));

  const row = admin.lastInsert();
  assertEqual(row.variant, 'template', 'a switched-off gateway means the template');
  assertEqual(row.citations, null, 'no citations without a model');
  assertEqual(row.fallback_reason, 'the AI gateway is switched off', 'the reason names the switch');
  assertEqual(admin.reserveCalls().length, 0, 'no budget is reserved while the switch is off');
});

Deno.test('the llm arm with no stored facts falls back and says so', async () => {
  const admin = draftAdmin({ arm: 'llm', facts: [] });

  await echoDraftEmail(context(admin));

  const row = admin.lastInsert();
  assertEqual(row.variant, 'template', 'nothing to cite means the template');
  assertEqual(row.citations, null, 'no citations without facts');
  assertEqual(
    row.fallback_reason,
    'no facts were stored for this lead',
    'the reason says the facts are missing',
  );
  assertEqual(admin.reserveCalls().length, 0, 'no budget is spent on an unciteable draft');
});
