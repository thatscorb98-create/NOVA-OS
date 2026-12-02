import { createCoreTools, type AdminLike, type PageOutcome } from '../_shared/tools/core.ts';
import { loggedToolContext, type ToolCallWriter } from '../_shared/tools/logging.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import type { Tool, ToolContext } from '../_shared/tools/types.ts';
import { validateInput } from '../_shared/tools/validate.ts';

/**
 * Phase 0, step 2 tests.
 *
 *   deno test supabase/functions/tests/tool_registry_test.ts
 *
 * Everything here runs offline: the registry is pure, and the core tools are
 * given fake deps. No provider key, no database, no model call.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return { ownerId: 'owner-1', ...overrides };
}

function echoTool(overrides: Partial<Tool> = {}): Tool {
  return {
    name: 'echo_value',
    description: 'Return the value it was given, for registry tests only.',
    risk: 'read',
    idempotent: true,
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string', minLength: 1 } },
      required: ['value'],
      additionalProperties: false,
    },
    run: async (input) => ({ ok: true, output: { value: input.value } }),
    ...overrides,
  };
}

function fakeAdmin() {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const inserts: Record<string, unknown>[] = [];
  let insertError: { code?: string; message: string } | null = null;
  let insertedRows: unknown[] = [{ id: 'memory-1' }];

  const admin: AdminLike = {
    from() {
      return {
        insert(row: Record<string, unknown>) {
          inserts.push(row);
          return {
            select() {
              return Promise.resolve({ data: insertedRows, error: insertError });
            },
          };
        },
      };
    },
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      return Promise.resolve({ data: [{ id: 'job-1' }], error: null });
    },
  };

  return {
    admin,
    rpcCalls,
    inserts,
    setInsertError(error: { code?: string; message: string } | null) {
      insertError = error;
    },
    setInsertedRows(rows: unknown[]) {
      insertedRows = rows;
    },
  };
}

function coreRegistry(page: PageOutcome = { ok: false, reason: 'not used', httpStatus: 0 }) {
  const fake = fakeAdmin();
  const searches: { query: string; limit: number }[] = [];
  const registry = createToolRegistry(
    createCoreTools({
      admin: fake.admin,
      search: async (query, limit) => {
        searches.push({ query, limit });
        return [{ title: 'Acme Dental', url: 'https://acme.example', snippet: 'A dentist in Leeds.' }];
      },
      fetchPage: async () => page,
    }),
  );
  return { registry, fake, searches };
}

Deno.test('the registry refuses a duplicate or badly named tool', () => {
  const registry = createToolRegistry([echoTool()]);

  let duplicate = false;
  try {
    registry.register(echoTool());
  } catch {
    duplicate = true;
  }
  assert(duplicate, 'a duplicate name must be refused');

  let badName = false;
  try {
    registry.register(echoTool({ name: 'Echo Value' }));
  } catch {
    badName = true;
  }
  assert(badName, 'a non-snake_case name must be refused');
});

Deno.test('the registry refuses a tool with no real description', () => {
  let refused = false;
  try {
    createToolRegistry([echoTool({ description: 'short' })]);
  } catch {
    refused = true;
  }
  assert(refused, 'a description written for the model is required');
});

Deno.test('an unknown tool returns a structured failure, never a throw', async () => {
  const registry = createToolRegistry([echoTool()]);
  const result = await registry.run('does_not_exist', {}, ctx());
  assert(!result.ok, 'must fail');
  assert((result.error ?? '').includes('unknown tool'), `names the tool: ${result.error}`);
});

Deno.test('invalid input is refused before the tool runs', async () => {
  let ran = false;
  const registry = createToolRegistry([
    echoTool({ run: async () => { ran = true; return { ok: true, output: null }; } }),
  ]);

  const missing = await registry.run('echo_value', {}, ctx());
  assert(!missing.ok && !ran, 'missing required field never runs the tool');
  assert((missing.error ?? '').includes('value is required'), `names the field: ${missing.error}`);

  const wrong = await registry.run('echo_value', { value: 7 }, ctx());
  assert(!wrong.ok && !ran, 'wrong type never runs');
  assert((wrong.error ?? '').includes('must be a string'), `names the type: ${wrong.error}`);

  const extra = await registry.run('echo_value', { value: 'x', nope: true }, ctx());
  assert(!extra.ok && !ran, 'unknown field is refused');
  assert((extra.error ?? '').includes('not an allowed field'), `explains the extra field: ${extra.error}`);
});

Deno.test('enum, range and length constraints are enforced', () => {
  const schema = {
    type: 'object' as const,
    properties: {
      mode: { type: 'string' as const, enum: ['a', 'b'] },
      count: { type: 'integer' as const, minimum: 1, maximum: 3 },
      tags: { type: 'array' as const, items: { type: 'string' as const }, maxItems: 2 },
      name: { type: 'string' as const, minLength: 2, maxLength: 4 },
    },
    additionalProperties: false,
  };

  assert(validateInput(schema, { mode: 'a', count: 2, tags: ['x'], name: 'ok' }).length === 0, 'valid passes');
  assert(validateInput(schema, { mode: 'c' }).some((i) => i.includes('one of')), 'enum enforced');
  assert(validateInput(schema, { count: 4 }).some((i) => i.includes('at most 3')), 'maximum enforced');
  assert(validateInput(schema, { count: 1.5 }).some((i) => i.includes('integer')), 'integer enforced');
  assert(validateInput(schema, { tags: ['a', 'b', 'c'] }).some((i) => i.includes('at most 2')), 'maxItems enforced');
  assert(validateInput(schema, { name: 'x' }).some((i) => i.includes('at least 2')), 'minLength enforced');
  assert(validateInput(schema, { tags: [1] }).some((i) => i.includes('tags[0]')), 'item paths are reported');
});

Deno.test('a tool that throws becomes a structured failure', async () => {
  const registry = createToolRegistry([
    echoTool({ run: async () => { throw new Error('provider exploded'); } }),
  ]);

  const result = await registry.run('echo_value', { value: 'x' }, ctx());
  assert(!result.ok, 'a throw must not escape');
  assert(result.error === 'provider exploded', `the message survives: ${result.error}`);
});

Deno.test('a tool failure without a reason still explains itself', async () => {
  const registry = createToolRegistry([echoTool({ run: async () => ({ ok: false, output: null }) })]);
  const result = await registry.run('echo_value', { value: 'x' }, ctx());
  assert(!result.ok, 'fails');
  assert((result.error ?? '').includes('failed without a reason'), 'never an empty error');
});

Deno.test('output over the cap is truncated, not passed through', async () => {
  const registry = createToolRegistry([
    echoTool({
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      maxOutputChars: 100,
      run: async () => ({ ok: true, output: { blob: 'x'.repeat(5000) } }),
    }),
  ]);

  const result = await registry.run('echo_value', {}, ctx());
  assert(result.ok, 'the call succeeded');
  const output = result.output as { truncated?: boolean; chars?: number; preview?: string };
  assert(output.truncated === true, 'marked truncated');
  assert((output.preview ?? '').length === 100, 'preview is exactly the cap');
  assert((output.chars ?? 0) > 5000, 'reports the real size');
});

Deno.test('spend and external_send tools need an approval for that exact tool', async () => {
  const registry = createToolRegistry([
    echoTool(),
    echoTool({ name: 'draft_email', risk: 'spend' }),
    echoTool({ name: 'send_email', risk: 'external_send' }),
  ]);

  const unapproved = await registry.run('send_email', { value: 'x' }, ctx());
  assert(!unapproved.ok, 'no approval, no send');
  assert((unapproved.error ?? '').includes('approval required'), `says why: ${unapproved.error}`);

  const wrongTool = await registry.run('send_email', { value: 'x' }, ctx({ approval: { id: 'a1', tool: 'draft_email' } }));
  assert(!wrongTool.ok, 'an approval for another tool is not a pass');

  const draftUnapproved = await registry.run('draft_email', { value: 'x' }, ctx());
  assert(!draftUnapproved.ok, 'spend also needs approval');

  const approved = await registry.run('send_email', { value: 'x' }, ctx({ approval: { id: 'a1', tool: 'send_email' } }));
  assert(approved.ok, 'an approval for this tool lets it run');

  const write = await registry.run('echo_value', { value: 'x' }, ctx());
  assert(write.ok, 'read and write tools run without approval');
});

Deno.test('definitions expose name, description and schema to the model', () => {
  const { registry } = coreRegistry();
  const defs = registry.definitions();
  assert(defs.length === 6, `six tools are wrapped, got ${defs.length}`);
  for (const definition of defs) {
    assert(definition.type === 'function', 'function shape');
    assert(definition.function.name.length > 0, 'name present');
    assert(definition.function.description.length > 60, 'description written for the model');
    assert(definition.function.parameters.type === 'object', 'object schema');
  }
});

Deno.test('web_search returns hits and defaults the limit to five', async () => {
  const { registry, searches } = coreRegistry();
  const result = await registry.run('web_search', { query: 'dentists in Leeds' }, ctx());
  assert(result.ok, `search succeeded: ${result.error}`);
  assert(searches[0].limit === 5, 'default limit is five');

  const output = result.output as { count: number; results: { url: string }[] };
  assert(output.count === 1 && output.results[0].url === 'https://acme.example', 'hits are returned');
});

Deno.test('web_search reports a missing provider instead of inventing results', async () => {
  const registry = createToolRegistry(
    createCoreTools({
      admin: fakeAdmin().admin,
      search: async () => { throw new Error('No search provider is configured.'); },
      fetchPage: async () => ({ ok: false, reason: 'unused', httpStatus: 0 }),
    }),
  );

  const result = await registry.run('web_search', { query: 'anything' }, ctx());
  assert(!result.ok, 'fails closed');
  assert((result.error ?? '').includes('No search provider'), 'repeats the real reason');
});

Deno.test('fetch_page maps a refused page to a failure with its status', async () => {
  const { registry } = coreRegistry({ ok: false, reason: 'robots.txt disallows this path', httpStatus: 403 });
  const result = await registry.run('fetch_page', { url: 'https://acme.example/private' }, ctx());
  assert(!result.ok, 'a refused page is not a page');
  assert((result.error ?? '').includes('robots.txt'), 'reason kept');
  assert((result.error ?? '').includes('403'), 'status kept');
});

Deno.test('fetch_page caps the page text it hands to the model', async () => {
  const page: PageOutcome = {
    ok: true,
    evidence: {
      url: 'https://acme.example',
      finalUrl: 'https://acme.example',
      httpStatus: 200,
      title: 'Acme Dental',
      description: 'A dentist.',
      text: 'word '.repeat(5000),
      emails: ['hi@acme.example'],
      hasHttps: true,
      wordCount: 5000,
    },
  };

  const { registry } = coreRegistry(page);
  const result = await registry.run('fetch_page', { url: 'https://acme.example' }, ctx());
  assert(result.ok, 'page read');
  const output = result.output as { text: string; textTruncated: boolean };
  assert(output.text.length === 6000, 'text capped at 6000 characters');
  assert(output.textTruncated === true, 'says it was truncated');
});

Deno.test('save_note writes company memory for the owner', async () => {
  const { registry, fake } = coreRegistry();
  const result = await registry.run('save_note', { note: 'Prices start at 250 pounds.', scope: 'company' }, ctx());
  assert(result.ok, `saved: ${result.error}`);

  const row = fake.inserts[0];
  assert(row.owner_id === 'owner-1', 'owner scoped');
  // company_memory.source has a check constraint; anything outside this list
  // makes save_note fail on every call, which the first live run showed.
  const allowed = ['owner', 'agent', 'nova', 'mission', 'conversation', 'local_sync', 'system'];
  assert(allowed.includes(row.source as string), `source ${String(row.source)} is refused by company_memory_source_check`);
  assert(row.text === 'Prices start at 250 pounds.', 'text stored');
});

Deno.test('save_note treats a duplicate as success, not an error', async () => {
  const { registry, fake } = coreRegistry();
  fake.setInsertError({ code: '23505', message: 'duplicate key value violates unique constraint' });

  const result = await registry.run('save_note', { note: 'Prices start at 250 pounds.' }, ctx());
  assert(result.ok, 'a duplicate is success');
  const output = result.output as { deduplicated: boolean };
  assert(output.deduplicated === true, 'says it was already present');
});

Deno.test('a project note without a project id is refused', async () => {
  const { registry } = coreRegistry();
  const result = await registry.run('save_note', { note: 'Something durable.', scope: 'project' }, ctx());
  assert(!result.ok, 'refused');
  assert((result.error ?? '').includes('projectId'), 'names the missing field');
});

Deno.test('create_job cannot queue sends or money actions', async () => {
  const { registry, fake } = coreRegistry();

  const send = await registry.run('create_job', { kind: 'relay.send_email' }, ctx());
  assert(!send.ok, 'send is not queueable through the model');
  assert(fake.rpcCalls.length === 0, 'nothing was queued');

  const payment = await registry.run('create_job', { kind: 'relay.create_payment_intent' }, ctx());
  assert(!payment.ok, 'payment records are not queueable through the model');
});

Deno.test('create_job queues an allowed kind with the owner and a stable key', async () => {
  const { registry, fake } = coreRegistry();

  const first = await registry.run('create_job', { kind: 'atlas.research', payload: { leadId: 'lead-1' } }, ctx());
  const second = await registry.run('create_job', { kind: 'atlas.research', payload: { leadId: 'lead-1' } }, ctx());
  assert(first.ok && second.ok, 'both queued');

  const [a, b] = fake.rpcCalls;
  assert(a.fn === 'enqueue_agent_job', 'uses the real queue RPC');
  assert(a.args.p_owner_id === 'owner-1', 'owner scoped');
  assert(a.args.p_kind === 'atlas.research', 'kind passed through');
  assert(a.args.p_idempotency_key === b.args.p_idempotency_key, 'the same payload reuses one key');
  assert((first.output as { jobId: string }).jobId === 'job-1', 'returns the job id');
});

Deno.test('draft_email queues a draft and never a send', async () => {
  const { registry, fake } = coreRegistry();
  const result = await registry.run(
    'draft_email',
    { leadId: 'lead-12345678' },
    ctx({ approval: { id: 'approval-1', tool: 'draft_email' } }),
  );

  assert(result.ok, `drafted: ${result.error}`);
  assert(fake.rpcCalls[0].args.p_kind === 'echo.draft_email', 'queues the draft handler');
  assert(fake.rpcCalls.length === 1, 'nothing else was queued');
});

// --- the run log -----------------------------------------------------------

function fakeRunLog(): {
  rows: Record<string, unknown>[];
  writer: ToolCallWriter;
  fail(message: string): void;
} {
  const rows: Record<string, unknown>[] = [];
  let failure: string | null = null;

  const writer: ToolCallWriter = {
    from(table: 'tool_calls') {
      assert(table === 'tool_calls', 'only the run log is written');
      return {
        insert(row: Record<string, unknown>) {
          rows.push(row);
          return Promise.resolve({ error: failure === null ? null : { message: failure } });
        },
      };
    },
  };

  return {
    rows,
    writer,
    fail(message: string) {
      failure = message;
    },
  };
}

Deno.test('every registry call writes exactly one tool_calls row', async () => {
  const log = fakeRunLog();
  const registry = createToolRegistry([
    echoTool(),
    echoTool({ name: 'send_email', risk: 'external_send' }),
    echoTool({
      name: 'broken_tool',
      risk: 'write',
      run: async () => {
        throw new Error('provider exploded');
      },
    }),
  ]);
  const runCtx = loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-1' });

  await registry.run('echo_value', { value: 'hello' }, runCtx);
  await registry.run('does_not_exist', {}, runCtx);
  await registry.run('echo_value', {}, runCtx);
  await registry.run('send_email', { value: 'hi' }, runCtx);
  await registry.run('broken_tool', { value: 'x' }, runCtx);

  assert(log.rows.length === 5, `one row per call, got ${log.rows.length}`);

  const success = log.rows[0];
  assert(success.tool === 'echo_value' && success.ok === true && success.risk === 'read', 'a success is logged with its risk');
  assert(success.run_id === 'run-1' && success.owner_id === 'owner-1', 'scoped to the run and the owner');
  assert(typeof success.duration_ms === 'number' && (success.duration_ms as number) >= 0, 'duration recorded');

  const unknown = log.rows[1];
  assert(unknown.tool === 'does_not_exist' && unknown.ok === false, 'an unknown tool is logged as a failure');
  assert(unknown.risk === null, 'an unknown tool has no risk');

  const invalid = log.rows[2];
  assert(invalid.ok === false, 'invalid input is logged');
  assert(String((invalid.output as { error: string }).error).includes('value is required'), 'the refusal reason is kept');

  const refused = log.rows[3];
  assert(refused.ok === false && refused.risk === 'external_send', 'an approval refusal is logged');

  const thrown = log.rows[4];
  assert(thrown.ok === false, 'a throw is logged as a failure');
  assert(String((thrown.output as { error: string }).error) === 'provider exploded', 'the real reason is kept');
});

Deno.test('the logged row holds an input fingerprint, never the input', async () => {
  const log = fakeRunLog();
  const registry = createToolRegistry([
    echoTool({ name: 'send_email', risk: 'external_send' }),
  ]);
  const runCtx = loggedToolContext(log.writer, {
    ownerId: 'owner-1',
    runId: 'run-1',
    approval: { id: 'approval-1', tool: 'send_email' },
  });

  await registry.run('send_email', { value: 'card 4111 1111 1111 1111' }, runCtx);

  const row = log.rows[0];
  const storedInput = row.input as { hash?: string };
  assert(typeof storedInput.hash === 'string' && storedInput.hash.length === 8, 'only an 8-character fingerprint is stored');
  assert(Object.keys(storedInput).join(',') === 'hash', 'the input row carries no values');
  assert(!JSON.stringify(row).includes('4111'), 'the refused card number is not stored');
  assert(String((row.output as { error: string }).error).includes('a card number'), 'the refusal reason is stored');
});

Deno.test('a failed log write does not change the tool result', async () => {
  const log = fakeRunLog();
  log.fail('connection reset');
  const registry = createToolRegistry([echoTool()]);
  const logged: string[] = [];

  const result = await registry.run(
    'echo_value',
    { value: 'x' },
    {
      ...loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-1' }),
      log: (level, message) => {
        logged.push(`${level}: ${message}`);
      },
    },
  );

  assert(result.ok, 'the call still succeeds');
  assert(logged.some((line) => line.startsWith('error:')), 'the logging failure is reported through ctx.log');
});

Deno.test('a call without a run is not written to the log', async () => {
  const log = fakeRunLog();
  const registry = createToolRegistry([echoTool()]);

  await registry.run('echo_value', { value: 'x' }, ctx());

  assert(log.rows.length === 0, 'no runId, no row');
});
