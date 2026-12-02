import { HANDLERS } from '../_shared/jobs.ts';
import { REHEARSAL_STAGES } from '../_shared/handlers/rehearsal.ts';
import type { JobContext, JobHandler } from '../_shared/jobs.ts';
import { createCoreTools, type PageOutcome } from '../_shared/tools/core.ts';
import {
  createHandlerTools,
  handlerToolName,
  HANDLER_TOOL_SPECS,
} from '../_shared/tools/handler-tools.ts';
import { loggedToolContext, type ToolCallWriter } from '../_shared/tools/logging.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import { agentToolRegistry } from '../_shared/tools/wiring.ts';
import type { ToolContext } from '../_shared/tools/types.ts';

/**
 * Phase 0 tests: the 25 cloud handlers behind the registry.
 *
 *   deno test supabase/functions/tests/handler_tools_test.ts
 *
 * The handler map is injected, so every call here is offline: no queue row, no
 * provider key, no database, no model call. `wiring.ts` is also loaded, with a
 * fake client, to prove the registry the app builds wraps every handler.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

/** The handlers only touch `from()` and `rpc()`; the tests never reach them. */
function fakeAdmin(): JobContext['admin'] {
  return {} as unknown as JobContext['admin'];
}

function fakeHandlers(overrides: Record<string, JobHandler> = {}) {
  const calls: { kind: string; ctx: JobContext }[] = [];
  const handlers: Record<string, JobHandler> = {};

  for (const kind of Object.keys(HANDLERS)) {
    handlers[kind] = async (ctx) => {
      calls.push({ kind, ctx });
      return { ok: true, kind, payload: ctx.job.payload };
    };
  }

  for (const [kind, handler] of Object.entries(overrides)) handlers[kind] = handler;

  return { handlers, calls };
}

function fakeRunLog(): { rows: Record<string, unknown>[]; writer: ToolCallWriter } {
  const rows: Record<string, unknown>[] = [];
  const writer: ToolCallWriter = {
    from(table: 'tool_calls') {
      assert(table === 'tool_calls', 'only the run log is written');
      return {
        insert(row: Record<string, unknown>) {
          rows.push(row);
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  return { rows, writer };
}

function registryWith(handlers: Record<string, JobHandler>, includeCore = false) {
  const page: PageOutcome = { ok: false, reason: 'unused', httpStatus: 0 };
  const core = includeCore
    ? createCoreTools({ admin: {} as never, search: async () => [], fetchPage: async () => page })
    : [];
  return createToolRegistry([...core, ...createHandlerTools({ admin: fakeAdmin(), handlers })]);
}

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return { ownerId: 'owner-1', ...overrides };
}

Deno.test('every job kind has exactly one tool spec, and no spec invents a kind', () => {
  const kinds = Object.keys(HANDLERS).sort();
  const specKinds = HANDLER_TOOL_SPECS.map((spec) => spec.kind).sort();

  assert(
    JSON.stringify(kinds) === JSON.stringify(specKinds),
    `specs and HANDLERS disagree: handlers=${kinds.join(',')} specs=${specKinds.join(',')}`,
  );
  assert(HANDLER_TOOL_SPECS.length === 25, `25 handlers, got ${HANDLER_TOOL_SPECS.length} specs`);

  const names = HANDLER_TOOL_SPECS.map((spec) => handlerToolName(spec.kind));
  assert(new Set(names).size === names.length, 'two kinds must not share a tool name');
  for (const name of names) {
    assert(/^[a-z][a-z0-9_]{1,63}$/.test(name), `"${name}" is not a registry-legal name`);
  }
});

Deno.test('all 25 abilities are reachable through one registry, and none twice', () => {
  const { handlers } = fakeHandlers();
  const registry = registryWith(handlers, true);

  // 6 core tools plus 22 handler tools: the three aliased kinds would only
  // duplicate a capability the model can already reach.
  assert(registry.size() === 28, `expected 28 tools, got ${registry.size()}`);

  for (const spec of HANDLER_TOOL_SPECS) {
    const name = handlerToolName(spec.kind);
    if (spec.coveredBy !== undefined) {
      assert(registry.has(spec.coveredBy), `${spec.kind} should be reachable as ${spec.coveredBy}`);
      assert(!registry.has(name), `${spec.kind} must not be registered twice`);
    } else {
      assert(registry.has(name), `${spec.kind} has no registered tool`);
    }
  }
});

Deno.test('the registry the app builds wraps every handler and stays owner-scoped', () => {
  const registry = agentToolRegistry(fakeAdmin());

  // 6 core tools, Phase 1's `write_plan` scratchpad and `read_stored_output`
  // re-fetch tool, and 22 handler tools.
  assert(registry.size() === 30, `expected 30 tools, got ${registry.size()}`);

  for (const kind of Object.keys(HANDLERS)) {
    const spec = HANDLER_TOOL_SPECS.find((entry) => entry.kind === kind);
    if (spec === undefined) throw new Error(`${kind} has no spec`);
    const name = spec.coveredBy === undefined ? handlerToolName(kind) : spec.coveredBy;
    assert(registry.has(name), `${kind} is not reachable in the production registry`);
  }

  for (const definition of registry.definitions()) {
    assert(definition.function.description.length > 60, `${definition.function.name} needs a model description`);
  }
});

Deno.test('a handler call through the registry is written to tool_calls', async () => {
  const log = fakeRunLog();
  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);
  const runCtx = loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-1' });

  const result = await registry.run(
    'atlas_research',
    { leadId: 'lead-12345678', snippet: 'Open six days a week.' },
    runCtx,
  );

  assert(result.ok, `the handler ran: ${result.error}`);
  assert(calls.length === 1, 'the handler ran exactly once');

  const job = calls[0].ctx.job;
  assert(job.kind === 'atlas.research', 'the job row names the real kind');
  assert(job.owner_id === 'owner-1', 'the job row is owner-scoped');
  assert(job.id === 'run-1', 'the run id stands in for the queued job id');
  assert(job.payload.leadId === 'lead-12345678', 'the input becomes the payload');
  assert(job.payload.snippet === 'Open six days a week.', 'optional hints are passed through');

  assert(log.rows.length === 1, `exactly one row, got ${log.rows.length}`);
  const row = log.rows[0];
  assert(row.tool === 'atlas_research', 'the row names the tool');
  assert(row.risk === 'write', 'the row carries the risk class');
  assert(row.ok === true, 'the row says it succeeded');
  assert(row.run_id === 'run-1' && row.owner_id === 'owner-1', 'the row is scoped to the run and owner');
});

Deno.test('a handler that throws is a logged failure, not a throw into the loop', async () => {
  const log = fakeRunLog();
  const { handlers, calls } = fakeHandlers({
    'forge.produce': async () => {
      throw new Error('Production is switched off, so no file was generated.');
    },
  });
  const registry = registryWith(handlers);
  const runCtx = loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-2' });

  const result = await registry.run('forge_produce', { jobId: 'job-12345678' }, runCtx);

  assert(!result.ok, 'the throw must not escape');
  assert((result.error ?? '').includes('switched off'), `the real reason survives: ${result.error}`);
  assert(calls.length === 0, 'the fake never recorded a call');
  assert(log.rows.length === 1 && log.rows[0].ok === false, 'the failure is logged');
  assert(String((log.rows[0].output as { error: string }).error).includes('switched off'), 'the reason is in the row');
});

Deno.test('a handler that reports ok:false is logged as a failure', async () => {
  const log = fakeRunLog();
  const { handlers } = fakeHandlers({
    'ai.probe': async () => ({ ok: false, reason: 'daily_cap', detail: 'the day is spent' }),
  });
  const registry = registryWith(handlers);
  const runCtx = loggedToolContext(log.writer, {
    ownerId: 'owner-1',
    runId: 'run-3',
    approval: { id: 'approval-1', tool: 'ai_probe' },
  });

  const result = await registry.run('ai_probe', {}, runCtx);

  assert(!result.ok, 'a reported failure is a failed call');
  assert((result.error ?? '').includes('daily_cap'), `names the reason: ${result.error}`);
  assert((result.error ?? '').includes('the day is spent'), `keeps the detail: ${result.error}`);
  assert(log.rows.length === 1 && log.rows[0].ok === false, 'the row says failed');
});

Deno.test('spend and external_send handler tools need an approval for that exact tool', async () => {
  const log = fakeRunLog();
  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);
  const runCtx = loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-4' });

  const autoSend = await registry.run('relay_auto_send', { messageId: 'message-1234' }, runCtx);
  assert(!autoSend.ok && (autoSend.error ?? '').includes('approval required'), 'no approval, no send');
  assert(calls.length === 0, 'the send handler never ran');

  const probe = await registry.run('ai_probe', {}, runCtx);
  assert(!probe.ok && (probe.error ?? '').includes('approval required'), 'no approval, no model call');
  assert(calls.length === 0, 'the probe never ran');

  assert(log.rows.length === 2, 'both refusals are logged');
  assert(log.rows[0].risk === 'external_send' && log.rows[0].ok === false, 'the send refusal is logged');
  assert(log.rows[1].risk === 'spend' && log.rows[1].ok === false, 'the spend refusal is logged');

  const approved = await registry.run(
    'relay_auto_send',
    { messageId: 'message-1234' },
    ctx({ runId: 'run-4', approval: { id: 'approval-1', tool: 'relay_auto_send' } }),
  );
  assert(approved.ok, `an approval for this tool lets it run: ${approved.error}`);
  assert(calls.length === 1, 'the send handler ran once, only with approval');
});

Deno.test('the two money-state tools are approval-only even though they are writes', async () => {
  const log = fakeRunLog();
  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);
  const runCtx = loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-6' });

  const cases: [string, Record<string, unknown>][] = [
    ['relay_create_payment_intent', { quoteId: 'quote-12345678' }],
    ['relay_record_payment', { intentId: 'intent-12345678', status: 'pending' }],
  ];

  for (const [tool, input] of cases) {
    const refused = await registry.run(tool, input, runCtx);
    assert(
      !refused.ok && (refused.error ?? '').includes('approval required'),
      `${tool} must be approval-only: ${refused.error}`,
    );
  }
  assert(calls.length === 0, 'neither money-state handler ran without an approval');

  // An approval for the other payment tool is not a pass for this one.
  const wrong = await registry.run(
    'relay_record_payment',
    { intentId: 'intent-12345678', status: 'pending' },
    loggedToolContext(log.writer, {
      ownerId: 'owner-1',
      runId: 'run-6',
      approval: { id: 'approval-1', tool: 'relay_create_payment_intent' },
    }),
  );
  assert(!wrong.ok, 'an approval naming the other payment tool is refused');
  assert(calls.length === 0, 'still nothing ran');

  for (const [tool, input] of cases) {
    const approved = await registry.run(
      tool,
      input,
      loggedToolContext(log.writer, {
        ownerId: 'owner-1',
        runId: 'run-6',
        approval: { id: 'approval-2', tool },
      }),
    );
    assert(approved.ok, `${tool} runs with its own approval: ${approved.error}`);
  }
  assert(calls.length === 2, 'both handlers ran once, only with their own approvals');

  assert(log.rows.length === 5, `every call is logged, got ${log.rows.length}`);
  assert(log.rows[0].risk === 'write' && log.rows[0].ok === false, 'the refusal is logged with its real risk class');
  assert(
    String((log.rows[0].output as { error: string }).error).includes('approval required'),
    'the row says why it was refused',
  );
});

Deno.test('only the money-state tools are approval-only, and ordinary writes still run', async () => {
  const flagged = HANDLER_TOOL_SPECS.filter((spec) => spec.requiresApproval === true)
    .map((spec) => spec.kind)
    .sort();
  assert(
    JSON.stringify(flagged) === JSON.stringify(['relay.create_payment_intent', 'relay.record_payment']),
    `only the two money-state tools carry the flag, got ${flagged.join(',')}`,
  );

  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);
  const result = await registry.run('nova_orchestrate', {}, ctx());
  assert(result.ok, `an ordinary write tool still runs unapproved: ${result.error}`);
  assert(calls.length === 1, 'the orchestrator handler ran');
});

Deno.test('a card number in a handler input is refused before the approval gate', async () => {
  const log = fakeRunLog();
  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);
  const runCtx = loggedToolContext(log.writer, { ownerId: 'owner-1', runId: 'run-5' });

  const result = await registry.run('relay_send_checkout', { quoteId: '4111111111111111' }, runCtx);

  assert(!result.ok, 'refused');
  assert((result.error ?? '').includes('a card number'), `names the secret: ${result.error}`);
  assert((result.error ?? '').includes('rules.md'), 'cites the rule');
  assert(calls.length === 0, 'the checkout handler never ran');
  assert(log.rows.length === 1 && log.rows[0].risk === 'external_send', 'the refusal is logged once');
  assert(!JSON.stringify(log.rows[0]).includes('4111'), 'the card number is not stored in the run log');
});

Deno.test('a handler tool only accepts the fields its handler reads', async () => {
  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);

  const extra = await registry.run('atlas_research', { leadId: 'lead-12345678', note: 'ignored' }, ctx());
  assert(!extra.ok && (extra.error ?? '').includes('not an allowed field'), `refused: ${extra.error}`);
  assert(calls.length === 0, 'the handler never ran with a field it would silently drop');

  const missing = await registry.run('closer_draft_reply', {}, ctx({ approval: { id: 'a', tool: 'closer_draft_reply' } }));
  assert(!missing.ok && (missing.error ?? '').includes('eventId is required'), `names the field: ${missing.error}`);
});

Deno.test('a handler that is not installed is a structured failure', async () => {
  const registry = registryWith({});
  const result = await registry.run('forge_produce', { jobId: 'job-12345678' }, ctx());
  assert(!result.ok, 'fails closed');
  assert((result.error ?? '').includes('not installed'), `says what is missing: ${result.error}`);
});

Deno.test('a call outside a run still gets a stable, owner-scoped job id', async () => {
  const log = fakeRunLog();
  const { handlers, calls } = fakeHandlers();
  const registry = registryWith(handlers);

  await registry.run('atlas_research', { leadId: 'lead-12345678' }, ctx());

  assert(calls[0].ctx.job.id === 'direct:owner-1', 'the owner stands in for the run, so a retry cannot double-charge');
  assert(log.rows.length === 0, 'a call without a writer writes no row');
});

Deno.test('the rehearsal stage enum cannot drift from the handler', () => {
  const spec = HANDLER_TOOL_SPECS.find((entry) => entry.kind === 'rehearsal.run');
  if (spec === undefined) throw new Error('rehearsal.run has no spec');
  const stage = spec.inputSchema.properties?.stage?.enum;
  assert(JSON.stringify(stage) === JSON.stringify([...REHEARSAL_STAGES]), 'the schema lists exactly the stages the handler accepts');
});
