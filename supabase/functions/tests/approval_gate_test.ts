import {
  runAgentLoop,
  type AgentDeps,
  type AgentMessage,
  type AgentModelOutcome,
  type AgentModelRequest,
  type AgentRun,
  type ApprovalRecord,
  type ApprovalPort,
  type RunContextPort,
} from '../_shared/agent/loop.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import type { CostStore, DailyUsage } from '../_shared/tools/cost_guard.ts';
import { utcDay } from '../_shared/tools/cost_guard.ts';
import type { Approval, Tool, ToolContext } from '../_shared/tools/types.ts';

/**
 * Phase 1, step 2 tests — approval gating.
 *
 *   deno test --allow-env supabase/functions/tests/approval_gate_test.ts
 *
 * Offline: the pause, the approval row, the decision and the stored
 * conversation are fakes. No database, no app, no provider, no model call.
 *
 * What these tests prove: an `external_send`, `spend` or `requiresApproval`
 * call pauses the run as `waiting_approval` with the exact call stored; a run
 * resumes only on a decision; `approved` runs the model's call, `edited` runs
 * the owner's input, `rejected` runs nothing and tells the model so; a pending
 * decision never steps the run; and a resume without its conversation or its
 * approval fails instead of guessing.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const DAY = utcDay(new Date());

function runRecord(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    runId: 'run-1',
    ownerId: 'owner-1',
    goal: 'Draft the outreach email for the plumber.',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
    ...overrides,
  };
}

function textReply(text: string) {
  return {
    ok: true as const,
    reply: { text, toolCalls: [], tokensIn: 10, tokensOut: 5 },
  };
}

function callReply(name: string, input: unknown, id = 'call-1') {
  return {
    ok: true as const,
    reply: { text: 'Calling the tool.', toolCalls: [{ id, name, input }], tokensIn: 20, tokensOut: 8 },
  };
}

interface StepRow {
  idx: number;
  kind: string;
  content: Record<string, unknown>;
}

interface ExecutedCall {
  input: unknown;
  approval: Approval | undefined;
}

function harness(options: {
  replies?: AgentModelOutcome[];
  tools?: Tool[];
  approvals?: ApprovalRecord[];
  saved?: { messages: AgentMessage[]; nextIdx: number } | null;
  daily?: DailyUsage | null;
  run?: Partial<AgentRun>;
  resume?: { approvalId: string };
} = {}) {
  const replies = [...(options.replies ?? [])];
  const modelCalls: AgentModelRequest[] = [];
  const rows: StepRow[] = [];
  const savedWrites: { idx: number; messages: AgentMessage[] }[] = [];
  const requests: { call: { id: string; name: string; input: unknown }; risk: string | null }[] = [];
  const verdicts = [...(options.approvals ?? [])];
  const executed: ExecutedCall[] = [];

  const finished: { status: string; summary: string }[] = [];

  let saved = options.saved ?? null;
  let status = 'running';
  let restarts = 0;

  const base = runRecord(options.run);

  const store: CostStore = {
    async readDaily() {
      return options.daily ?? null;
    },
    async stopRun() {
      throw new Error('a paused run is not a stopped run');
    },
  };

  const approvals: ApprovalPort = {
    async request(input) {
      requests.push({ call: { id: input.call.id, name: input.call.name, input: input.call.input }, risk: input.risk });
      status = 'waiting_approval';
      return { approvalId: 'approval-1' };
    },
    async load({ approvalId }) {
      return verdicts.find((verdict) => verdict.approvalId === approvalId) ?? null;
    },
  };

  const context: RunContextPort = {
    async save(input) {
      savedWrites.push({ idx: input.idx, messages: input.messages });
      saved = { messages: [...input.messages], nextIdx: input.idx + 1 };
    },
    async load() {
      return saved;
    },
  };

  const deps: AgentDeps = {
    registry: createToolRegistry(options.tools ?? []),
    store,
    approvals,
    context,
    runs: {
      async load() {
        return { ...base, status: status as AgentRun['status'], steps: saved?.nextIdx ?? base.steps };
      },
      async restart() {
        restarts += 1;
        status = 'running';
      },
    },
    steps: {
      async logStep(input) {
        rows.push({ idx: input.idx, kind: input.kind, content: input.content });
      },
      async finishRun(input) {
        finished.push({ status: input.status, summary: input.summary });
      },
    },
    model: {
      estimateCents() {
        return 3;
      },
      async call(request) {
        modelCalls.push(request);
        const next = replies.shift();
        if (!next) throw new Error('the model was called more often than the test queued');
        return next;
      },
    },
  };

  return {
    deps,
    run: base,
    resume: options.resume,
    modelCalls,
    rows,
    savedWrites,
    requests,
    executed,
    finished,
    get restarts() {
      return restarts;
    },
    get saved() {
      return saved;
    },
  };
}

function recordingTool(overrides: Partial<Tool> = {}) {
  const executed: ExecutedCall[] = [];
  const tool: Tool = {
    name: 'send_email',
    description: 'Send one email, for approval tests only.',
    risk: 'external_send',
    idempotent: false,
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string', minLength: 1 } },
      required: ['to'],
      additionalProperties: false,
    },
    run: async (input, ctx: ToolContext) => {
      executed.push({ input, approval: ctx.approval });
      return { ok: true, output: { sent: true } };
    },
    ...overrides,
  };
  return { tool, executed };
}

// ---------------------------------------------------------------------------
// Pausing
// ---------------------------------------------------------------------------

Deno.test('an external_send call pauses the run with the exact call stored', async () => {
  const { tool, executed } = recordingTool();
  const h = harness({ replies: [callReply('send_email', { to: 'owner@example.com' })], tools: [tool] });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'waiting_approval', 'the run pauses instead of running the call');
  assert(result.approvalId === 'approval-1', 'the outcome names the approval to decide');
  assert(executed.length === 0, 'the call never ran before the decision');
  assert(h.requests.length === 1, 'one approval was requested');
  assert(h.requests[0].call.name === 'send_email', 'the exact tool is stored');
  assert(
    (h.requests[0].call.input as { to: string }).to === 'owner@example.com',
    'the exact input is stored, not a summary of it',
  );
  assert(h.requests[0].risk === 'external_send', 'the risk class is stored for the card');
  assert(h.savedWrites.length === 1, 'the conversation is stored before the pause');
  assert(
    h.savedWrites[0].messages.some((message) => message.role === 'assistant'),
    'the assistant message that asked for the call is stored',
  );
  assert(result.steps === 2, 'one model step and the stored conversation');
  assert(h.finished.length === 0, 'a paused run is not finished as done');
});

Deno.test('a spend call and a requiresApproval write both pause the run', async () => {
  const spend = recordingTool({ name: 'buy_credit', risk: 'spend', inputSchema: { type: 'object' } });
  const recording = recordingTool({
    name: 'record_payment',
    risk: 'write',
    requiresApproval: true,
    inputSchema: { type: 'object' },
  });

  for (const { tool } of [spend, recording]) {
    const h = harness({ replies: [callReply(tool.name, {})], tools: [tool] });
    const result = await runAgentLoop({ run: h.run, deps: h.deps });

    assert(result.status === 'waiting_approval', `${tool.name} pauses the run`);
    assert(h.requests.length === 1 && h.requests[0].call.name === tool.name, 'the call is stored');
    assert(h.rows.every((row) => row.kind !== 'tool'), 'no tool step ran before the decision');
  }
});

Deno.test('a read call still runs with no approval at all', async () => {
  const { tool, executed } = recordingTool({
    name: 'read_page',
    risk: 'read',
    inputSchema: { type: 'object' },
  });
  const h = harness({ replies: [callReply('read_page', {}), textReply('Done.')], tools: [tool] });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the read call does not pause the run');
  assert(executed.length === 1, 'it ran straight away');
  assert(h.requests.length === 0, 'no approval was asked for a read');
});

Deno.test('the registry is what decides which tools pause', () => {
  const registry = createToolRegistry([
    recordingTool().tool,
    recordingTool({ name: 'read_page', risk: 'read' }).tool,
    recordingTool({ name: 'record_payment', risk: 'write', requiresApproval: true }).tool,
  ]);

  assert(registry.approvalFor('send_email').required, 'external_send pauses');
  assert(registry.approvalFor('send_email').risk === 'external_send', 'its risk is reported');
  assert(registry.approvalFor('record_payment').required, 'requiresApproval pauses');
  assert(!registry.approvalFor('read_page').required, 'read does not pause');
  assert(registry.approvalFor('no_such_tool').required === false, 'an unknown tool cannot pause');
});

// ---------------------------------------------------------------------------
// Resuming
// ---------------------------------------------------------------------------

function paused(options: {
  verdict: ApprovalRecord['status'];
  editedInput?: unknown;
  saved?: { messages: AgentMessage[]; nextIdx: number } | null;
  approvals?: ApprovalRecord[];
} = { verdict: 'approved' }) {
  const saved = options.saved === undefined
    ? {
        messages: [
          { role: 'user' as const, content: 'Draft the outreach email for the plumber.' },
          { role: 'assistant' as const, content: 'Calling the tool.' },
        ],
        nextIdx: 2,
      }
    : options.saved;

  const approval: ApprovalRecord = {
    approvalId: 'approval-1',
    status: options.verdict,
    call: { id: 'call-1', name: 'send_email', input: { to: 'owner@example.com' } },
    risk: 'external_send',
    editedInput: options.editedInput ?? null,
  };

  return { saved, approvals: options.approvals ?? [approval] };
}

Deno.test('approving resumes the paused call and the run continues to done', async () => {
  const { tool, executed } = recordingTool();
  const state = paused({ verdict: 'approved' });
  const h = harness({
    replies: [textReply('Sent; the run is done.')],
    tools: [tool],
    saved: state.saved,
    approvals: state.approvals,
    run: { steps: 2 },
    resume: { approvalId: 'approval-1' },
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps, resume: h.resume });

  assert(result.status === 'done', 'the run resumes and finishes');
  assert(h.restarts === 1, 'the run was moved back to running once');
  assert(executed.length === 1, 'the paused call ran exactly once');
  assert(
    (executed[0].input as { to: string }).to === 'owner@example.com',
    'it ran with the input the model asked for',
  );
  assert(executed[0].approval?.id === 'approval-1', 'it carried the owner approval');
  assert(executed[0].approval?.tool === 'send_email', 'the approval names this exact tool');

  const resumed = h.modelCalls[0];
  assert(resumed.messages.length === 3, 'the stored conversation is loaded and the result appended');
  assert(resumed.messages[2].role === 'tool', 'the tool result is in the context');
  assert(resumed.messages[2].content.includes('sent'), 'the model can see the tool result');
  assert(h.rows.map((row) => row.kind).join(',') === 'tool,model', 'one tool row, then the model step');
});

Deno.test('editing an approval runs the owner\'s input instead of the model\'s', async () => {
  const { tool, executed } = recordingTool();
  const state = paused({ verdict: 'edited', editedInput: { to: 'owner@workshop.test' } });
  const h = harness({
    replies: [textReply('Sent to the edited address.')],
    tools: [tool],
    saved: state.saved,
    approvals: state.approvals,
    run: { steps: 2 },
  });

  const result = await runAgentLoop({
    run: h.run,
    deps: h.deps,
    resume: { approvalId: 'approval-1' },
  });

  assert(result.status === 'done', 'the run continues after the edit');
  assert(executed.length === 1, 'the call ran once');
  assert(
    (executed[0].input as { to: string }).to === 'owner@workshop.test',
    'the owner\'s edited input was used, not the model\'s',
  );
  assert(executed[0].approval?.id === 'approval-1', 'the edit still carries the approval');
});

Deno.test('rejecting an approval runs nothing and tells the model so', async () => {
  const { tool, executed } = recordingTool();
  const state = paused({ verdict: 'rejected' });
  const h = harness({
    replies: [textReply('Understood; nothing was sent.')],
    tools: [tool],
    saved: state.saved,
    approvals: state.approvals,
    run: { steps: 2 },
  });

  const result = await runAgentLoop({
    run: h.run,
    deps: h.deps,
    resume: { approvalId: 'approval-1' },
  });

  assert(result.status === 'done', 'the run continues after a rejection');
  assert(executed.length === 0, 'the rejected call never ran');
  assert(h.rows.length === 2 && h.rows[0].kind === 'tool', 'the rejection is logged as a tool step');
  assert(h.rows[0].content.ok === false, 'it is logged as not ok');
  assert(h.rows[1].kind === 'model', 'the model is asked again');

  const resumed = h.modelCalls[0];
  assert(resumed.messages[2].role === 'tool', 'the rejection is handed back as a tool result');
  assert(resumed.messages[2].content.includes('rejected'), 'the model is told the owner rejected it');
});

Deno.test('a pending approval is not stepped', async () => {
  const { tool, executed } = recordingTool();
  const state = paused({ verdict: 'pending' });
  const h = harness({
    replies: [textReply('This reply must never be used.')],
    tools: [tool],
    saved: state.saved,
    approvals: state.approvals,
    run: { steps: 2 },
  });

  const result = await runAgentLoop({
    run: h.run,
    deps: h.deps,
    resume: { approvalId: 'approval-1' },
  });

  assert(result.status === 'waiting_approval', 'the run stays paused');
  assert(result.approvalId === 'approval-1', 'the same approval is reported');
  assert(h.modelCalls.length === 0, 'the model was not called');
  assert(executed.length === 0, 'the call did not run');
  assert(h.restarts === 0, 'a pending decision does not restart the run');
});

Deno.test('a resume without its conversation fails instead of guessing', async () => {
  const { tool, executed } = recordingTool();
  const h = harness({
    replies: [textReply('This reply must never be used.')],
    tools: [tool],
    saved: null,
  });

  const result = await runAgentLoop({
    run: h.run,
    deps: h.deps,
    resume: { approvalId: 'approval-1' },
  });

  assert(result.status === 'failed', 'the resume fails');
  assert(
    result.detail?.includes('no stored conversation') === true,
    'the reason says what was missing',
  );
  assert(h.modelCalls.length === 0 && executed.length === 0, 'nothing was run');
});

Deno.test('a resume whose approval is not found fails instead of running the call', async () => {
  const { tool, executed } = recordingTool();
  const h = harness({
    replies: [textReply('This reply must never be used.')],
    tools: [tool],
    saved: paused().saved,
    approvals: [],
  });

  const result = await runAgentLoop({
    run: h.run,
    deps: h.deps,
    resume: { approvalId: 'approval-9' },
  });

  assert(result.status === 'failed', 'the resume fails');
  assert(result.detail?.includes('approval-9') === true, 'the reason names the missing approval');
  assert(h.modelCalls.length === 0 && executed.length === 0, 'nothing was run');
  assert(h.restarts === 0, 'a run with no decision is not restarted');
});
