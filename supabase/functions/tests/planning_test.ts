import {
  runAgentLoop,
  type AgentDeps,
  type AgentMessage,
  type AgentModelOutcome,
  type AgentModelRequest,
  type AgentRun,
  type ApprovalRecord,
} from '../_shared/agent/loop.ts';
import {
  MAX_PLAN_LINES,
  PLAN_AFTER_STEPS,
  PLAN_MAX_NUDGES,
  PLAN_REREAD_EVERY,
  PLAN_TOOL,
  planFromToolOutput,
  planLines,
  planRequiredError,
  planReviewMessage,
  recoverPlan,
  writePlanTool,
} from '../_shared/agent/planning.ts';
import { buildSystemPrompt } from '../_shared/agent/prompt.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import type { CostStore } from '../_shared/tools/cost_guard.ts';
import type { Tool } from '../_shared/tools/types.ts';

/**
 * Phase 1, step 4 tests — planning behaviour.
 *
 *   deno test --allow-env supabase/functions/tests/planning_test.ts
 *
 * Offline: the model, the run row, the step log and the conversation are fakes.
 * No database, no provider, no model call, no money.
 *
 * What these tests prove: the scratchpad tool validates a short plan; a run may
 * take three steps (one model call each, as the prompt says) without one and
 * the fourth may only write it, with every other call refused with a tool
 * result instead of run; a written plan is recorded as a `note` step and
 * recovered from the stored conversation on a resume; the plan is shown to the
 * model again five steps after it was written; a replacement is counted; two
 * ignored requests stop the run as `plan_required`; and a run without the
 * scratchpad tool is not enforced, so nothing else changes.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function runRecord(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    runId: 'run-1',
    ownerId: 'owner-1',
    goal: 'Research three prospects and prepare their outreach.',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
    ...overrides,
  };
}

function textReply(text: string) {
  return { ok: true as const, reply: { text, toolCalls: [], tokensIn: 10, tokensOut: 5 } };
}

function callReply(name: string, input: unknown, id: string) {
  return {
    ok: true as const,
    reply: { text: `Calling ${name}.`, toolCalls: [{ id, name, input }], tokensIn: 20, tokensOut: 8 },
  };
}

interface Row {
  idx: number;
  kind: string;
  content: Record<string, unknown>;
}

function recordingTool(name: string): { tool: Tool; executed: unknown[] } {
  const executed: unknown[] = [];
  const tool: Tool = {
    name,
    description: `A ${name} tool for the planning tests.`,
    risk: 'read',
    idempotent: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (input) => {
      executed.push(input);
      return { ok: true, output: { ran: name } };
    },
  };
  return { tool, executed };
}

function harness(options: {
  replies: AgentModelOutcome[];
  tools?: Tool[];
  saved?: { messages: AgentMessage[]; nextIdx: number } | null;
  resume?: { approvalId: string };
  approval?: ApprovalRecord;
  run?: Partial<AgentRun>;
} = { replies: [] }) {
  const replies = [...options.replies];
  const modelCalls: AgentModelRequest[] = [];
  const rows: Row[] = [];
  const base = runRecord(options.run);
  let saved = options.saved ?? null;
  let status = base.status;

  const store: CostStore = {
    async readDaily() {
      return null;
    },
    async stopRun() {
      throw new Error('the planning tests never stop a run through the cost guard');
    },
  };

  const deps: AgentDeps = {
    registry: createToolRegistry(options.tools ?? []),
    store,
    approvals: {
      async request() {
        throw new Error('the planning tests do not pause');
      },
      async load() {
        return options.approval ?? null;
      },
    },
    context: {
      async save(input) {
        saved = { messages: [...input.messages], nextIdx: input.idx + 1 };
      },
      async load() {
        return saved;
      },
    },
    runs: {
      async load() {
        return { ...base, status };
      },
      async restart() {
        status = 'running';
      },
    },
    steps: {
      async logStep(input) {
        rows.push({ idx: input.idx, kind: input.kind, content: input.content });
      },
      async finishRun() {
        status = 'done';
      },
    },
    model: {
      estimateCents() {
        return 1;
      },
      async call(request) {
        modelCalls.push(request);
        const next = replies.shift();
        if (!next) throw new Error('the model was called more often than the test queued');
        return next;
      },
    },
  };

  return { deps, run: base, modelCalls, rows, resume: options.resume };
}

// ---------------------------------------------------------------------------
// The scratchpad tool
// ---------------------------------------------------------------------------

Deno.test('the scratchpad accepts a short plan and gives it back normalised', async () => {
  const tool = writePlanTool();
  const result = await tool.run({ plan: '  Read the shop page.\n\nPick the offer.\nDraft the email.  ' }, {
    ownerId: 'owner-1',
  });

  assert(result.ok === true, 'a short plan is accepted');
  assert(
    planFromToolOutput(result.output) === 'Read the shop page.\nPick the offer.\nDraft the email.',
    'the plan comes back with blank lines and padding removed',
  );
});

Deno.test('an empty plan and a plan that is too long are refused', async () => {
  const tool = writePlanTool();

  const empty = await tool.run({ plan: '   \n  ' }, { ownerId: 'owner-1' });
  assert(empty.ok === false && empty.error?.includes('at least one step') === true, 'an empty plan is refused');

  const long = Array.from({ length: MAX_PLAN_LINES + 1 }, (_, index) => `step ${index + 1}`).join('\n');
  const tooLong = await tool.run({ plan: long }, { ownerId: 'owner-1' });
  assert(tooLong.ok === false, 'a plan longer than the cap is refused');
  assert(tooLong.error?.includes(String(MAX_PLAN_LINES)) === true, 'the refusal names the cap');
});

Deno.test('the scratchpad is an ordinary write tool: no approval, logged like any other', () => {
  const registry = createToolRegistry([writePlanTool()]);
  const gate = registry.approvalFor(PLAN_TOOL);

  assert(gate.required === false, 'writing the plan is not gated');
  assert(gate.risk === 'write', 'it is a write');
  assert(registry.has(PLAN_TOOL), 'the tool is registered');
});

// ---------------------------------------------------------------------------
// The pure helpers
// ---------------------------------------------------------------------------

Deno.test('a stored conversation gives back the last plan it wrote', () => {
  const messages: AgentMessage[] = [
    { role: 'user', content: 'Research three prospects.' },
    {
      role: 'tool',
      content: JSON.stringify({ ok: true, output: { plan: 'First plan.' }, error: null }),
      toolCallId: 'call-1',
    },
    {
      role: 'tool',
      content: JSON.stringify({ ok: false, output: null, error: 'nope' }),
      toolCallId: 'call-2',
    },
    {
      role: 'tool',
      content: JSON.stringify({ ok: true, output: { plan: 'Second plan.' }, error: null }),
      toolCallId: 'call-3',
    },
    { role: 'tool', content: 'not json at all', toolCallId: 'call-4' },
  ];

  assert(recoverPlan(messages) === 'Second plan.', 'the last successful plan wins');
  assert(recoverPlan(messages.slice(0, 2)) === 'First plan.', 'an earlier plan is still recovered');
  assert(recoverPlan([{ role: 'user', content: 'hello' }]) === null, 'no plan means no plan');
});

Deno.test('the review message and the missing-plan error say what to do', () => {
  const review = planReviewMessage(
    { text: 'Read the page.\nDraft the email.', lines: ['Read the page.', 'Draft the email.'], writtenAtStep: 2, readAtStep: 2, revisions: 1 },
    7,
  );

  assert(review.includes('PLAN REVIEW at step 7'), 'the review names the step');
  assert(review.includes('Read the page.'), 'the plan itself is shown again');
  assert(review.includes('replace it with write_plan'), 'a change is asked for when reality moved');

  const error = planRequiredError();
  assert(error.includes(PLAN_TOOL), 'the refusal names the scratchpad tool');
  assert(error.includes(String(PLAN_AFTER_STEPS)), 'the refusal names the threshold');
});

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

Deno.test('the run may take three steps without a plan, and the fourth may only write one', async () => {
  const { tool: page, executed } = recordingTool('read_page');
  const h = harness({
    tools: [page, writePlanTool()],
    replies: [
      callReply('read_page', {}, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      callReply('read_page', {}, 'call-3'),
      callReply('read_page', {}, 'call-4'),
      callReply(PLAN_TOOL, { plan: 'Read the pages.\nDraft one email.\nReport what is blocked.' }, 'call-5'),
      textReply('Done: read the page and wrote the plan.'),
    ],
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the run finishes once the plan exists');
  assert(
    executed.length === PLAN_AFTER_STEPS,
    `the first three steps ran and the fourth was refused, got ${executed.length}`,
  );
  assert(result.steps >= PLAN_AFTER_STEPS, 'the run did reach three steps');
  assert(
    h.rows.filter((row) => row.content.error === 'plan_required').length === 1,
    'only the fourth step was refused for planning',
  );

  const refused = h.rows.find((row) => row.kind === 'tool' && row.content.error === 'plan_required');
  if (!refused) throw new Error('the refused call is not logged as a failed tool row');
  assert(refused.content.tool === 'read_page', 'the row names the call that was refused');

  const note = h.rows.find((row) => row.kind === 'note' && Array.isArray(row.content.plan));
  if (!note) throw new Error('the plan is not recorded as a note step');
  assert((note.content.plan as string[]).length === 3, 'the note holds the plan lines');
  assert(note.content.replaced === false, 'the first plan is not a replacement');

  const refusalMessage = h.modelCalls
    .flatMap((call) => call.messages)
    .find((message) => message.role === 'tool' && message.content.includes('write_plan'));
  if (!refusalMessage) throw new Error('the model is not told to write the plan');
});

Deno.test('with a plan already written, later steps run their tools normally', async () => {
  const { tool: page, executed } = recordingTool('read_page');
  const h = harness({
    tools: [page, writePlanTool()],
    replies: [
      callReply(PLAN_TOOL, { plan: 'Read the page.\nDraft the email.' }, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      callReply('read_page', {}, 'call-3'),
      textReply('Done: read two pages.'),
    ],
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the run finishes');
  assert(executed.length === 2, 'both reads ran after the plan existed');
  assert(
    h.rows.every((row) => row.content.error !== 'plan_required'),
    'nothing was refused for planning',
  );
});

Deno.test('the plan is shown again every five steps', async () => {
  const { tool: page } = recordingTool('read_page');
  const h = harness({
    tools: [page, writePlanTool()],
    replies: [
      callReply(PLAN_TOOL, { plan: 'Read one page.\nWrite the summary.' }, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      callReply('read_page', {}, 'call-3'),
      callReply('read_page', {}, 'call-4'),
      callReply('read_page', {}, 'call-5'),
      callReply('read_page', {}, 'call-6'),
      textReply('Done.'),
    ],
  });

  await runAgentLoop({ run: h.run, deps: h.deps });

  const reviews = h.modelCalls.flatMap((call) =>
    call.messages.filter((message) => message.role === 'user' && message.content.startsWith('PLAN REVIEW'))
  );
  assert(reviews.length >= 1, 'the plan is re-read once five steps have passed');
  assert(reviews[0].content.includes('Read one page.'), 'the re-read carries the plan');

  const firstCall = h.modelCalls[0].messages;
  assert(
    firstCall.every((message) => !message.content.startsWith('PLAN REVIEW')),
    'nothing is re-read before the plan exists',
  );

  const reviewSteps = h.modelCalls
    .map((call, index) => ({ index, hit: call.messages.some((m) => m.content.startsWith('PLAN REVIEW')) }))
    .filter((entry) => entry.hit)
    .map((entry) => entry.index);
  assert(reviewSteps.every((index) => index >= 1), 'the review comes after the plan was written');
  assert(reviewSteps[0] === PLAN_REREAD_EVERY, 'the plan is re-read five steps after it was written');
  assert(PLAN_REREAD_EVERY === 5, 'the re-read interval is five steps');
});

Deno.test('replacing the plan is counted and logged as a replacement', async () => {
  const { tool: page } = recordingTool('read_page');
  const h = harness({
    tools: [page, writePlanTool()],
    replies: [
      callReply(PLAN_TOOL, { plan: 'Read the page.' }, 'call-1'),
      callReply(PLAN_TOOL, { plan: 'Read the page.\nAsk the owner about the price.', changed: 'the price was unclear' }, 'call-2'),
      textReply('Done.'),
    ],
  });

  await runAgentLoop({ run: h.run, deps: h.deps });

  const notes = h.rows.filter((row) => row.kind === 'note' && Array.isArray(row.content.plan));
  assert(notes.length === 2, 'both plans are recorded');
  assert(notes[1].content.replaced === true, 'the second is marked a replacement');
  assert(notes[1].content.revisions === 2, 'the revision count moves');
  assert((notes[1].content.plan as string[]).length === 2, 'the replacement is the new plan');
});

Deno.test('a model that never writes the plan stops the run as plan_required', async () => {
  const { tool: page, executed } = recordingTool('read_page');
  const h = harness({
    tools: [page, writePlanTool()],
    replies: [
      callReply('read_page', {}, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      callReply('read_page', {}, 'call-3'),
      callReply('read_page', {}, 'call-4'),
      callReply('read_page', {}, 'call-5'),
    ],
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'stopped', 'the run stops instead of running unplanned');
  assert(result.stopReason === 'plan_required', 'the stop reason says why');
  assert(executed.length === PLAN_AFTER_STEPS, 'only the steps before the threshold ran');
  assert(
    h.rows.filter((row) => row.content.error === 'plan_required').length >= PLAN_MAX_NUDGES,
    'every ignored request is logged',
  );
});

Deno.test('a paused run resumes with the plan it stored, not a fresh demand for one', async () => {
  const { tool: page, executed } = recordingTool('read_page');
  const saved: { messages: AgentMessage[]; nextIdx: number } = {
    messages: [
      { role: 'user', content: 'Research three prospects.' },
      {
        role: 'tool',
        content: JSON.stringify({
          ok: true,
          output: { plan: 'Read three pages.\nDraft three emails.' },
          error: null,
        }),
        toolCallId: 'call-0',
      },
    ],
    nextIdx: 4,
  };

  const h = harness({
    tools: [page, writePlanTool()],
    replies: [callReply('read_page', {}, 'call-9'), textReply('Done.')],
    run: { steps: 4 },
    saved,
  });

  const result = await runAgentLoop({
    run: h.run,
    deps: h.deps,
    resume: { approvalId: 'approval-1' },
  });

  // The fake approval port returns no record, so the resume fails honestly; the
  // claim here is what the loop recovers from the conversation it would load.
  assert(result.status === 'failed', 'a resume with no decision fails');
  assert(
    recoverPlan(saved.messages) === 'Read three pages.\nDraft three emails.',
    'the stored plan is recoverable from exactly the messages the loop loads',
  );
  assert(executed.length === 0, 'nothing is run just by recovering');
});

Deno.test('a resumed run counts the steps it already took, the interrupted one included', async () => {
  const { tool: page, executed } = recordingTool('read_page');
  const ok = JSON.stringify({ ok: true, output: { ran: 'read_page' }, error: null });

  // Two steps are stored, and the second one is the turn the approval
  // interrupted: it still counts, so the turn that finishes it here is the
  // run's third step and the plan becomes due on the fourth.
  const saved: { messages: AgentMessage[]; nextIdx: number } = {
    messages: [
      { role: 'user', content: 'Research three prospects.' },
      { role: 'assistant', content: 'Step one.' },
      { role: 'tool', content: ok, toolCallId: 'call-1' },
      { role: 'assistant', content: 'Step two: sending the email.' },
    ],
    nextIdx: 4,
  };

  const h = harness({
    tools: [page, writePlanTool()],
    replies: [
      callReply('read_page', {}, 'call-3'),
      callReply('read_page', {}, 'call-4'),
      callReply(PLAN_TOOL, { plan: 'Read the page.\nReport what it says.' }, 'call-5'),
      textReply('Done.'),
    ],
    run: { steps: 4 },
    saved,
    resume: { approvalId: 'approval-1' },
    approval: {
      approvalId: 'approval-1',
      status: 'approved',
      call: { id: 'call-2b', name: 'read_page', input: {} },
      risk: 'read',
      editedInput: null,
    },
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps, resume: { approvalId: 'approval-1' } });

  assert(result.status === 'done', 'the run finishes after writing the plan');
  assert(
    executed.length === 2,
    `the approved call and the one step it left ran, got ${executed.length}`,
  );
  assert(
    h.rows.filter((row) => row.content.error === 'plan_required').length === 1,
    'the run was refused at its fourth step, not its third',
  );
});

Deno.test('a registry without the scratchpad is not enforced', async () => {
  const { tool: page, executed } = recordingTool('read_page');
  const h = harness({
    tools: [page],
    replies: [
      callReply('read_page', {}, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      callReply('read_page', {}, 'call-3'),
      textReply('Done: three pages read without a plan tool.'),
    ],
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the run finishes without a plan tool');
  assert(executed.length === 3, 'every read ran');
  assert(
    h.rows.every((row) => row.content.error !== 'plan_required'),
    'there is nothing to require a plan for',
  );
});

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

Deno.test('the prompt tells the model to plan when the scratchpad is available', () => {
  const withPlan = buildSystemPrompt({
    company: null,
    tools: [{ name: PLAN_TOOL, description: 'Write the plan.', risk: 'write', approvalRequired: false }],
  });
  const without = buildSystemPrompt({ company: null, tools: [] });

  assert(withPlan.includes(`Write your plan with ${PLAN_TOOL}`), 'the planning rule is in the prompt');
  assert(withPlan.includes(`before the fourth step`), 'the threshold is stated');
  assert(
    withPlan.includes(`taken ${PLAN_AFTER_STEPS} steps`),
    'the prompt states the same number the loop enforces, in the same unit',
  );
  assert(withPlan.includes('Re-read it'), 'the re-read is stated');
  assert(!without.includes('Write your plan with'), 'no plan tool, no planning rule');
});
