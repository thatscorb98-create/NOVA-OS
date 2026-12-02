import {
  buildSystemPrompt,
  runAgentLoop,
  type AgentDeps,
  type AgentModelOutcome,
  type AgentModelRequest,
  type AgentRun,
} from '../_shared/agent/loop.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import { rulesPrompt } from '../_shared/tools/rules.ts';
import type { CostStore, DailyUsage } from '../_shared/tools/cost_guard.ts';
import { DEFAULT_COST_LIMITS, utcDay } from '../_shared/tools/cost_guard.ts';
import type { Tool, ToolCallRecord } from '../_shared/tools/types.ts';

/**
 * Phase 1, step 1 tests — the single agent loop skeleton.
 *
 *   deno test --allow-env supabase/functions/tests/agent_loop_test.ts
 *
 * Offline: the loop is pure plus ports, so every model call, every stop and
 * every step row here is a fake. No database, no provider, no model call, no
 * money.
 *
 * What these tests are for: proving the loop cannot pass a cap (the daily cap
 * is checked before the call and again when the ledger refuses it), cannot step
 * a closed run, cannot reach a tool without the registry's gate, and always
 * ends with a status the run log can show.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const DAY = utcDay(new Date());

function runRecord(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    runId: 'run-1',
    ownerId: 'owner-1',
    goal: 'Research one prospect and say what to do next.',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
    ...overrides,
  };
}

function textReply(text: string, overrides: Partial<{ tokensIn: number; tokensOut: number }> = {}) {
  return {
    ok: true as const,
    reply: {
      text,
      toolCalls: [],
      tokensIn: overrides.tokensIn ?? 10,
      tokensOut: overrides.tokensOut ?? 5,
    },
  };
}

function toolReply(name: string, input: unknown, text = '') {
  return {
    ok: true as const,
    reply: {
      text,
      toolCalls: [{ id: 'call-1', name, input }],
      tokensIn: 20,
      tokensOut: 8,
    },
  };
}

interface StepRow {
  runId: string;
  ownerId: string;
  idx: number;
  kind: string;
  content: Record<string, unknown>;
}

function harness(options: {
  replies?: AgentModelOutcome[];
  daily?: DailyUsage | null;
  run?: Partial<AgentRun>;
  statusAtLoad?: () => AgentRun['status'];
  tools?: Tool[];
} = {}) {
  const replies = [...(options.replies ?? [])];
  const modelCalls: AgentModelRequest[] = [];
  const stops: { runId: string; ownerId: string; reason: string }[] = [];
  const rows: StepRow[] = [];
  const finished: Record<string, unknown>[] = [];
  const toolRecords: ToolCallRecord[] = [];
  const base = runRecord(options.run);

  const store: CostStore = {
    async readDaily() {
      return options.daily ?? null;
    },
    async stopRun(input) {
      stops.push(input);
    },
  };

  // Step 1's tests never reach a gated call, so the approval ports are fakes
  // that refuse to be used: a pause here would fail the test rather than pass
  // silently through a path it was not written for.
  const pauses: { runId: string; tool: string }[] = [];
  const savedMessages: unknown[] = [];
  const approvalPorts: Pick<AgentDeps, 'approvals' | 'context'> = {
    approvals: {
      async request(input) {
        pauses.push({ runId: input.runId, tool: input.call.name });
        return { approvalId: 'approval-1' };
      },
      async load() {
        throw new Error('a step 1 test must not resume a run');
      },
    },
    context: {
      async save(input) {
        savedMessages.push(input.messages);
      },
      async load() {
        return null;
      },
    },
  };

  const deps: AgentDeps = {
    registry: createToolRegistry(options.tools ?? []),
    store,
    approvals: approvalPorts.approvals,
    context: approvalPorts.context,
    runs: {
      async load() {
        return { ...base, status: options.statusAtLoad?.() ?? base.status };
      },
      async restart() {
        throw new Error('a step 1 test must not resume a run');
      },
    },
    steps: {
      async logStep(input) {
        rows.push(input);
      },
      async finishRun(input) {
        finished.push(input);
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
    toolLog(record) {
      toolRecords.push(record);
    },
  };

  return { deps, base, modelCalls, stops, rows, finished, toolRecords, pauses, savedMessages };
}

function echoTool(overrides: Partial<Tool> = {}): Tool {
  return {
    name: 'echo_value',
    description: 'Return the value it was given, for loop tests only.',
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

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

Deno.test('the system prompt carries the rulebook and the goal opens the conversation', async () => {
  const h = harness({ replies: [textReply('Done: nothing to research yet.')] });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'done', 'a text-only reply finishes the run');
  assert(h.modelCalls.length === 1, 'exactly one model call');

  const request = h.modelCalls[0];
  assert(request.system === buildSystemPrompt(), 'the system prompt is the built prompt');
  assert(request.system.includes(rulesPrompt()), 'the prompt contains rulesPrompt() verbatim');
  assert(request.system.includes('COMPANY RULES (rules.md v'), 'the rules are named by version');
  assert(
    request.messages.length === 1 &&
      request.messages[0].role === 'user' &&
      request.messages[0].content === h.base.goal,
    'the goal is the first user message',
  );
  assert(request.tools.length === 0, 'an empty registry offers the model no tools');
});

Deno.test('a registry tool list is offered to the model as definitions', async () => {
  const h = harness({ replies: [textReply('Done.')], tools: [echoTool()] });

  await runAgentLoop({ run: h.base, deps: h.deps });

  const tools = h.modelCalls[0].tools;
  assert(tools.length === 1 && tools[0].function.name === 'echo_value', 'the tool is defined');
});

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

Deno.test('a reply without tool calls finalizes the run with its summary and tokens', async () => {
  const h = harness({ replies: [textReply('Researched the prospect; nothing else is needed.')] });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'done', 'the run is done');
  assert(result.summary.includes('Researched the prospect'), 'the summary is the reply text');
  assert(result.steps === 1 && result.tokensIn === 10 && result.tokensOut === 5, 'counters are summed');
  assert(h.rows.length === 1 && h.rows[0].kind === 'model' && h.rows[0].idx === 0, 'one model step');
  assert(h.finished.length === 1, 'the run is closed once');
  assert(h.finished[0].status === 'done', 'it is closed as done');
  assert(h.finished[0].summary === 'Researched the prospect; nothing else is needed.', 'summary stored');
  assert(h.stops.length === 0, 'no stop reason is written for a run that finished');
});

// ---------------------------------------------------------------------------
// The daily cap — the two places it can refuse
// ---------------------------------------------------------------------------

Deno.test('the daily cap stops the run before the model is called', async () => {
  const h = harness({
    replies: [textReply('This reply must never be used.')],
    daily: { day: DAY, cents: DEFAULT_COST_LIMITS.maxCentsPerDay },
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'stopped', 'the run is stopped, not done');
  assert(result.stopReason === 'daily_cap', 'the stop reason is daily_cap');
  assert(h.modelCalls.length === 0, 'no model call was made');
  assert(h.stops.length === 1, 'the run was stopped');
  assert(h.stops[0].reason.startsWith('daily_cap: '), 'the stored reason is prefixed daily_cap');
  assert(h.finished.length === 0, 'a stopped run is not also finished as done');
  assert(h.rows.length === 0, 'no step row is written for a step that never ran');
});

Deno.test('the guard allows a day that stays under the cap with this call', async () => {
  // The estimate is 3 cents, so 95 spent plus 3 more still fits under 100.
  const h = harness({
    replies: [textReply('Done.')],
    daily: { day: DAY, cents: DEFAULT_COST_LIMITS.maxCentsPerDay - 5 },
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'done', 'a day that fits the estimate is allowed');
  assert(h.modelCalls.length === 1, 'the model was called');
  assert(h.stops.length === 0, 'nothing was stopped');
});

Deno.test('a daily_cap refusal from the ledger stops the run the same way', async () => {
  // The guard reads today's spend and allows it; `ai_reserve` refuses under its
  // lock because the day moved between the two. The loop must stop, not retry.
  const h = harness({
    replies: [
      {
        ok: false,
        reason: 'daily_cap',
        detail: 'The daily cap is reached (100 of 100 cents spent), so no model was called.',
      },
    ],
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'stopped', 'the run is stopped');
  assert(result.stopReason === 'daily_cap', 'the stop reason is daily_cap');
  assert(h.modelCalls.length === 1, 'the ledger refusal came from the one call attempted');
  assert(h.stops.length === 1 && h.stops[0].reason.startsWith('daily_cap: '), 'the run is stopped once');
  assert(h.stops[0].reason.includes('100 of 100 cents'), 'the ledger detail is kept');
});

// ---------------------------------------------------------------------------
// The run's own caps and the kill switch
// ---------------------------------------------------------------------------

Deno.test('a run at its step cap is stopped before another model call', async () => {
  const h = harness({
    replies: [textReply('This reply must never be used.')],
    run: { steps: DEFAULT_COST_LIMITS.maxStepsPerRun },
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'stopped', 'the run is stopped');
  assert(result.stopReason === 'step_cap', 'the stop reason is step_cap');
  assert(h.modelCalls.length === 0, 'no model call was made');
  assert(h.stops.length === 1 && h.stops[0].reason.startsWith('step_cap: '), 'the reason is stored');
});

Deno.test('the token cap stops the run once the run has spent its tokens', async () => {
  const h = harness({
    replies: [toolReply('echo_value', { value: 'hi' }, 'asking a tool')],
    tools: [echoTool()],
    run: { tokensIn: DEFAULT_COST_LIMITS.maxTokensPerRun },
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  // The first step was allowed (tokensIn 200k is exactly the cap, but the guard
  // refuses at or past it, so nothing ran) — either way it must be stopped.
  assert(result.status === 'stopped', 'the run is stopped');
  assert(result.stopReason === 'token_cap', 'the stop reason is token_cap');
  assert(h.modelCalls.length === 0, 'no model call was made');
});

Deno.test('a run stopped elsewhere is not stepped again', async () => {
  const h = harness({
    replies: [textReply('This reply must never be used.')],
    run: { status: 'stopped' },
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'stopped', 'the loop stops');
  assert(result.stopReason === 'run_closed', 'the reason is run_closed');
  assert(h.modelCalls.length === 0, 'no model call was made');
  assert(h.stops.length === 0, 'a closed run is not stopped twice');
});

Deno.test('a kill switch refusal mid-run stops the run', async () => {
  const h = harness({
    replies: [{ ok: false, reason: 'kill_switch', detail: 'The AI kill switch is off.' }],
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'stopped', 'the run is stopped');
  assert(result.stopReason === 'kill_switch', 'the reason is kill_switch');
  assert(h.stops.length === 1 && h.stops[0].reason.startsWith('kill_switch: '), 'the stop is stored');
});

Deno.test('a missing key fails the run honestly instead of pretending it worked', async () => {
  const h = harness({
    replies: [{ ok: false, reason: 'no_key', detail: 'No NIM_API_KEY is set, so no model was called.' }],
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'failed', 'the run failed');
  assert(result.detail?.includes('NIM_API_KEY') === true, 'the reason names the missing key');
  assert(h.stops.length === 0, 'a missing key is not a cap stop');
  assert(h.finished.length === 1 && h.finished[0].status === 'failed', 'the run is closed as failed');
  assert(h.rows.length === 1 && h.rows[0].kind === 'note', 'the refusal is a note step');
});

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

Deno.test('a tool call runs through the registry and its result rejoins the context', async () => {
  const h = harness({
    replies: [toolReply('echo_value', { value: 'prospect-42' }, 'checking the value'), textReply('All done.')],
    tools: [echoTool()],
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'done', 'the run finishes after the tool result');
  assert(h.modelCalls.length === 2, 'the model is called again with the result');

  const second = h.modelCalls[1];
  assert(second.messages.length === 3, 'goal, assistant text and the tool result are in context');
  assert(second.messages[2].role === 'tool', 'the last message is the tool result');
  assert(second.messages[2].content.includes('prospect-42'), 'the tool output is visible to the model');
  assert(second.messages[2].toolCallId === 'call-1', 'the result is tied to its call');

  assert(h.rows.map((row) => row.kind).join(',') === 'model,tool,model', 'steps are model, tool, model');
  assert(result.steps === 3, 'three step rows are counted');
  assert(h.toolRecords.length === 1, 'one tool_calls row was handed to the sink');
  assert(h.toolRecords[0].ok && h.toolRecords[0].tool === 'echo_value', 'the call is logged as ok');
  assert(h.toolRecords[0].risk === 'read', 'the risk class is logged');
});

Deno.test('an unapproved spend tool never runs and the loop does not bypass the gate', async () => {
  let ran = 0;
  const spendTool = echoTool({
    name: 'buy_thing',
    description: 'Spend money, for loop tests only.',
    risk: 'spend',
    run: async () => {
      ran += 1;
      return { ok: true, output: { bought: true } };
    },
  });

  const h = harness({
    replies: [toolReply('buy_thing', { value: 'ad-credit' }), textReply('Blocked: needs your approval.')],
    tools: [spendTool],
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  // Step 2 changed this: a gated call pauses the run instead of being handed a
  // refusal. The spend is still never executed, and the pause happens before
  // the registry would even be reached.
  assert(ran === 0, 'the spend tool never ran');
  assert(result.status === 'waiting_approval', 'the run pauses for the owner');
  assert(h.toolRecords.length === 0, 'the registry was not reached, so nothing ran');
});

Deno.test('an unknown tool is logged and handed back to the model, not thrown', async () => {
  const h = harness({
    replies: [toolReply('no_such_tool', { value: 'x' }), textReply('That tool does not exist.')],
  });

  const result = await runAgentLoop({ run: h.base, deps: h.deps });

  assert(result.status === 'done', 'the loop survives an unknown tool');
  assert(h.toolRecords.length === 1 && h.toolRecords[0].risk === null, 'logged with no risk class');
  const second = h.modelCalls[1];
  assert(second.messages[2].content.includes('unknown tool'), 'the error is shown to the model');
});
