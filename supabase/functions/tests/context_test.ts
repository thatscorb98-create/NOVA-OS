import {
  runAgentLoop,
  type AgentDeps,
  type AgentMessage,
  type AgentModelOutcome,
  type AgentModelRequest,
  type AgentRun,
} from '../_shared/agent/loop.ts';
import {
  COMPACT_AFTER_STEPS,
  KEEP_RECENT_STEPS,
  MAX_INLINE_TOOL_CHARS,
  MAX_STORED_CHUNK,
  MAX_SUMMARY_CHARS,
  STORED_OUTPUT_TOOL,
  compactMessages,
  outputRef,
  readStoredOutputTool,
  tierForStep,
  type ToolOutputStore,
} from '../_shared/agent/context.ts';
import { recoverPlan, writePlanTool } from '../_shared/agent/planning.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import type { CostStore } from '../_shared/tools/cost_guard.ts';
import type { Tool } from '../_shared/tools/types.ts';

/**
 * Phase 1, step 5 tests — context management.
 *
 *   deno test --allow-env supabase/functions/tests/context_test.ts
 *
 * Offline: the model, the run row, the step log, the conversation and the output
 * store are fakes. No database, no provider, no model call, no money.
 *
 * What these tests prove: older steps are replaced by one deterministic summary
 * that keeps the plan and any stored output reference; a result too large to
 * inline is stored under a stable reference id and can be read back in windows;
 * without a store the model is told the rest was not kept; and every model call
 * names a tier, with the cheapest model for routine steps and escalation only
 * for planning, a plan review or a run that is writing its deliverable.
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

function recordingTool(name: string): Tool {
  return {
    name,
    description: `A ${name} tool for the context tests.`,
    risk: 'read',
    idempotent: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => ({ ok: true, output: { ran: name } }),
  };
}

/** A read that returns a large but registry-allowed output. */
function largeTool(chars: number): Tool {
  return {
    name: 'read_page',
    description: 'Return a large page text, for the context tests only.',
    risk: 'read',
    idempotent: true,
    maxOutputChars: chars + 500,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => ({ ok: true, output: { text: 'x'.repeat(chars) } }),
  };
}

function fakeOutputs() {
  const texts = new Map<string, string>();
  const saves: { runId: string; callId: string; tool: string; text: string; ref: string }[] = [];

  const store: ToolOutputStore = {
    async save(input) {
      const ref = outputRef(input.runId, input.callId);
      texts.set(ref, input.text);
      saves.push({ ...input, ref });
      return { ref };
    },
    async read(input) {
      return texts.get(input.ref) ?? null;
    },
  };

  return { store, texts, saves };
}

function harness(options: {
  replies: AgentModelOutcome[];
  tools?: Tool[];
  outputs?: ToolOutputStore;
  writing?: boolean;
  run?: Partial<AgentRun>;
}) {
  const replies = [...options.replies];
  const modelCalls: AgentModelRequest[] = [];
  const rows: Row[] = [];
  const base = runRecord(options.run);
  let status = base.status;

  const store: CostStore = {
    async readDaily() {
      return null;
    },
    async stopRun() {
      throw new Error('the context tests never stop a run through the cost guard');
    },
  };

  const deps: AgentDeps = {
    registry: createToolRegistry(options.tools ?? []),
    store,
    approvals: {
      async request() {
        throw new Error('the context tests do not pause');
      },
      async load() {
        return null;
      },
    },
    context: {
      async save() {
        // Compaction is exercised through the messages the loop sends, which
        // this harness records; nothing here resumes.
      },
      async load() {
        return null;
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
    outputs: options.outputs,
  };

  return { deps, run: base, modelCalls, rows, writing: options.writing };
}

// ---------------------------------------------------------------------------
// The summary itself
// ---------------------------------------------------------------------------

/** A conversation of `steps` completed turns: one assistant message and one tool result each. */
function conversation(steps: number, text = 'Step text.'): AgentMessage[] {
  const messages: AgentMessage[] = [{ role: 'user', content: 'Research three prospects.' }];

  for (let step = 1; step <= steps; step += 1) {
    messages.push({ role: 'assistant', content: `${text} (${step})` });
    messages.push({
      role: 'tool',
      content: JSON.stringify({ ok: true, output: { ran: 'read_page' }, error: null }),
      toolCallId: `call-${step}`,
      toolName: 'read_page',
    });
  }

  return messages;
}

Deno.test('a short conversation is left alone', () => {
  const messages = conversation(COMPACT_AFTER_STEPS);
  const result = compactMessages(messages);

  assert(result.compacted === false, 'nothing is summarised below the threshold');
  assert(result.messages.length === messages.length, 'the conversation is unchanged');
});

Deno.test('older steps become one summary and the last steps stay in full', () => {
  const messages = conversation(COMPACT_AFTER_STEPS + 2);
  const result = compactMessages(messages);

  assert(result.compacted === true, 'a long conversation is compacted');
  assert(result.messages[0].content === 'Research three prospects.', 'the goal is kept');
  assert(result.messages[1].role === 'user', 'the summary is context the model reads');
  assert(result.messages[1].content.startsWith('CONTEXT SUMMARY'), 'the summary says what it is');
  assert(result.droppedSteps === COMPACT_AFTER_STEPS + 2 - KEEP_RECENT_STEPS, 'only the older steps were dropped');
  assert(result.keptSteps === KEEP_RECENT_STEPS, 'the last few steps are kept');

  const summary = result.messages[1].content;
  assert(summary.includes('Step 1'), 'the dropped steps are listed');
  assert(summary.includes('read_page ok'), 'the tool and its outcome are named');
  assert(!summary.includes(`(${COMPACT_AFTER_STEPS + 2})`), 'kept steps are not repeated in the summary');

  // Every tool message kept must still answer an assistant message that is kept.
  const kept = result.messages.slice(2);
  assert(kept[0].role === 'assistant', 'the kept region starts at a step boundary');
  for (let index = 0; index < kept.length; index += 1) {
    if (kept[index].role !== 'tool') continue;
    assert(kept[index - 1]?.role === 'assistant', 'no tool result is kept without its call');
  }
});

Deno.test('the plan survives compaction and is recovered from the stored summary', () => {
  const plan = 'Read the shop page.\nDraft the outreach email.\nReport what is blocked.';
  const messages = conversation(COMPACT_AFTER_STEPS + 2);
  const result = compactMessages(messages, { plan });

  assert(result.messages[1].content.includes('<<<PLAN'), 'the plan is carried in a marked block');
  assert(result.messages[1].content.includes('Draft the outreach email.'), 'the plan text is carried');
  assert(recoverPlan(result.messages) === plan, 'a resumed run recovers the plan from the summary');
});

Deno.test('a second compaction carries the earlier summary instead of losing it', () => {
  const first = compactMessages(conversation(COMPACT_AFTER_STEPS + 2));
  const grown: AgentMessage[] = [...first.messages];

  for (let step = 0; step < KEEP_RECENT_STEPS; step += 1) {
    grown.push({ role: 'assistant', content: `Later step ${step}.` });
    grown.push({
      role: 'tool',
      content: JSON.stringify({ ok: true, output: null, error: null }),
      toolCallId: `later-${step}`,
      toolName: 'read_page',
    });
  }

  const second = compactMessages(grown);
  assert(second.compacted === true, 'the grown conversation compacts again');
  const summaries = second.messages.filter(
    (message) => message.role === 'user' && message.content.startsWith('CONTEXT SUMMARY'),
  );
  assert(summaries.length === 1, 'there is one summary, not a stack of them');
  assert(summaries[0].content.includes('Earlier summary:'), 'the earlier summary is carried forward');
});

Deno.test('a stored output reference in a dropped step is kept in the summary', () => {
  const messages: AgentMessage[] = [{ role: 'user', content: 'Goal.' }];
  for (let step = 1; step <= COMPACT_AFTER_STEPS + 2; step += 1) {
    messages.push({ role: 'assistant', content: `Step ${step}.` });
    messages.push({
      role: 'tool',
      content: `{"ok":true}\nFull output is stored as out_1a2b3c4d; call read_stored_output.`,
      toolCallId: `call-${step}`,
      toolName: 'fetch_page',
    });
  }

  const result = compactMessages(messages);
  assert(result.messages[1].content.includes('out_1a2b3c4d'), 'the reference id survives the summary');
  assert(result.messages[1].content.includes('fetch_page ok'), 'the tool is named');
});

Deno.test('the summary stays bounded even when the dropped steps are long', () => {
  const messages = conversation(COMPACT_AFTER_STEPS + 2, 'x'.repeat(500));
  const result = compactMessages(messages);

  assert(result.messages[1].content.length <= MAX_SUMMARY_CHARS, 'the summary is capped');
});

// ---------------------------------------------------------------------------
// Large tool outputs
// ---------------------------------------------------------------------------

Deno.test('a huge tool output is stored behind a reference id and pointed to', async () => {
  const outputs = fakeOutputs();
  const h = harness({
    tools: [largeTool(20000)],
    replies: [callReply('read_page', {}, 'call-1'), textReply('Done.')],
    outputs: outputs.store,
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the run finishes');
  assert(outputs.saves.length === 1, 'exactly one output was stored');
  const saved = outputs.saves[0];
  assert(saved.callId === 'call-1', 'the stored output belongs to the call');
  assert(saved.text.length > MAX_INLINE_TOOL_CHARS, 'the full text was stored, not the preview');
  assert(saved.ref === outputRef('run-1', 'call-1'), 'the reference id is stable for the call');

  const toolMessage = h.modelCalls[1].messages.find((message) => message.role === 'tool');
  if (!toolMessage) throw new Error('the tool result did not rejoin the context');
  assert(toolMessage.content.length <= MAX_INLINE_TOOL_CHARS + 400, 'the inline result is capped');
  assert(toolMessage.content.includes(saved.ref), 'the model is told the reference id');
  assert(toolMessage.content.includes(STORED_OUTPUT_TOOL), 'the model is told how to re-fetch it');
});

Deno.test('after the plan the output has a reference; without a plan the same is true', async () => {
  const outputs = fakeOutputs();
  const h = harness({
    tools: [largeTool(5000), writePlanTool()],
    replies: [
      callReply('write_plan', { plan: 'Read.\nReport.' }, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      textReply('Done.'),
    ],
    outputs: outputs.store,
  });

  await runAgentLoop({ run: h.run, deps: h.deps });

  assert(outputs.saves.length === 1, 'the large read was stored');
  assert(outputs.saves[0].callId === 'call-2', 'the reference belongs to the read');
  const toolMessage = h.modelCalls[2].messages.filter((message) => message.role === 'tool').at(-1);
  if (!toolMessage) throw new Error('the read result is missing from the context');
  assert(toolMessage.content.includes(outputs.saves[0].ref), 'the plan step result carries the ref');
});

Deno.test('without a store the result is capped and says the rest was not kept', async () => {
  const h = harness({
    tools: [largeTool(20000)],
    replies: [callReply('read_page', {}, 'call-1'), textReply('Done.')],
  });

  await runAgentLoop({ run: h.run, deps: h.deps });

  const toolMessage = h.modelCalls[1].messages.find((message) => message.role === 'tool');
  if (!toolMessage) throw new Error('the tool result did not rejoin the context');
  assert(toolMessage.content.includes('no output store'), 'the model is told nothing was kept');
  assert(!/out_[0-9a-f]{8}/.test(toolMessage.content), 'no reference id is invented');
});

Deno.test('a stored output is read back in windows that reassemble exactly', async () => {
  const text = 'abcdefghij'.repeat(900); // 9000 characters, three windows.
  const tool = readStoredOutputTool();
  const ctx = {
    ownerId: 'owner-1',
    readStoredOutput: async (ref: string) => (ref === 'out_deadbeef' ? text : null),
  };

  const first = await tool.run({ ref: 'out_deadbeef' }, ctx);
  if (!first.ok) throw new Error(`the first read failed: ${first.error}`);
  const firstOutput = first.output as { text: string; next_offset: number | null; chars: number };
  assert(firstOutput.chars === text.length, 'the reader reports the full size');
  assert(firstOutput.text.length === MAX_STORED_CHUNK, 'one window is one chunk');
  assert(firstOutput.next_offset === MAX_STORED_CHUNK, 'the next offset continues the output');

  let assembled = firstOutput.text;
  let offset = firstOutput.next_offset;
  while (offset !== null) {
    const next = await tool.run({ ref: 'out_deadbeef', offset }, ctx);
    if (!next.ok) throw new Error(`a later read failed: ${next.error}`);
    const output = next.output as { text: string; next_offset: number | null };
    assembled += output.text;
    offset = output.next_offset;
  }

  assert(assembled === text, 'the windows reassemble to the stored output');
  assert(tool.risk === 'read', 'reading a stored output is a read');
});

Deno.test('a stored output that is not this run’s, or no store at all, is refused honestly', async () => {
  const tool = readStoredOutputTool();

  const missing = await tool.run(
    { ref: 'out_deadbeef' },
    { ownerId: 'owner-1', readStoredOutput: async () => null },
  );
  assert(missing.ok === false && missing.error?.includes('no stored output') === true, 'an unknown ref is refused');

  const noStore = await tool.run({ ref: 'out_deadbeef' }, { ownerId: 'owner-1' });
  assert(noStore.ok === false && noStore.error?.includes('no output store') === true, 'no store is named');
});

// ---------------------------------------------------------------------------
// The loop compacts
// ---------------------------------------------------------------------------

Deno.test('a long run compacts, logs the summary and sends fewer messages', async () => {
  const reads = Array.from({ length: COMPACT_AFTER_STEPS + 1 }, (_, index) =>
    callReply('read_page', {}, `call-${index + 1}`),
  );
  const h = harness({
    tools: [recordingTool('read_page')],
    replies: [...reads, textReply('Done after many steps.')],
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the run finishes');
  assert(h.modelCalls.length === COMPACT_AFTER_STEPS + 2, 'every turn called the model once');

  const notes = h.rows.filter((row) => row.kind === 'note' && typeof row.content.context_summary === 'string');
  assert(notes.length >= 1, 'compaction is recorded as a note step');
  assert(notes[0].content.dropped_steps === 3, 'the note says how many steps were summarised');

  const last = h.modelCalls.at(-1);
  if (!last) throw new Error('the final model call is missing');
  assert(last.messages[0].content === h.run.goal, 'the goal is still first');
  assert(
    last.messages.some((message) => message.role === 'user' && message.content.startsWith('CONTEXT SUMMARY')),
    'the model is sent the summary',
  );
  assert(last.messages.length <= 12, `the context is bounded, got ${last.messages.length} messages`);
});

// ---------------------------------------------------------------------------
// Model tiering
// ---------------------------------------------------------------------------

Deno.test('planning is escalated and routine steps use the cheapest tier', async () => {
  const h = harness({
    tools: [recordingTool('read_page'), writePlanTool()],
    replies: [
      callReply('write_plan', { plan: 'Read the page.\nReport.' }, 'call-1'),
      callReply('read_page', {}, 'call-2'),
      textReply('Done.'),
    ],
  });

  await runAgentLoop({ run: h.run, deps: h.deps });

  assert(h.modelCalls[0].tier === 'escalated', 'the planning step is escalated');
  assert(h.modelCalls[1].tier === 'routine', 'executing the plan is routine');
  assert(h.modelCalls[2].tier === 'routine', 'the closing step of a routine run is routine');

  const tiers = h.rows.filter((row) => row.kind === 'model').map((row) => row.content.tier);
  assert(tiers.join(',') === 'escalated,routine,routine', 'each model step records its tier');
});

Deno.test('a plan review is escalated, so the plan can be rewritten by the stronger model', async () => {
  const reads = Array.from({ length: 5 }, (_, index) => callReply('read_page', {}, `call-${index + 2}`));
  const h = harness({
    tools: [recordingTool('read_page'), writePlanTool()],
    replies: [
      callReply('write_plan', { plan: 'Read five pages.\nReport.' }, 'call-1'),
      ...reads,
      textReply('Done.'),
    ],
  });

  await runAgentLoop({ run: h.run, deps: h.deps });

  const reviewIndex = h.modelCalls.findIndex((call) =>
    call.messages.some((message) => message.role === 'user' && message.content.startsWith('PLAN REVIEW')),
  );
  assert(reviewIndex >= 0, 'the plan review happened');
  assert(h.modelCalls[reviewIndex].tier === 'escalated', 'the review step is escalated');
  assert(h.modelCalls[reviewIndex - 1].tier === 'routine', 'the step before it was routine');
});

Deno.test('a writing run is escalated after the plan, and a routine run is not', async () => {
  const replies = [
    callReply('write_plan', { plan: 'Read.\nDraft.' }, 'call-1'),
    callReply('read_page', {}, 'call-2'),
    textReply('Draft written.'),
  ];

  const writing = harness({
    tools: [recordingTool('read_page'), writePlanTool()],
    replies,
    writing: true,
  });
  await runAgentLoop({ run: writing.run, deps: writing.deps, writing: writing.writing });

  const routine = harness({
    tools: [recordingTool('read_page'), writePlanTool()],
    replies: [...replies],
  });
  await runAgentLoop({ run: routine.run, deps: routine.deps });

  assert(writing.modelCalls[1].tier === 'escalated', 'a writing run escalates its draft step');
  assert(routine.modelCalls[1].tier === 'routine', 'the same step is routine without the flag');
});

Deno.test('the tier rule is pure and cheap by default', () => {
  assert(tierForStep({ planning: false }) === 'routine', 'routine by default');
  assert(tierForStep({ planning: true }) === 'escalated', 'planning is escalated');
  assert(tierForStep({ planning: false, writing: true }) === 'escalated', 'writing is escalated');
  assert(tierForStep({ planning: true, writing: true }) === 'escalated', 'both still escalate once');
});

// ---------------------------------------------------------------------------
// The re-fetch tool is in the registry
// ---------------------------------------------------------------------------

Deno.test('read_stored_output is a registered read tool', () => {
  const registry = createToolRegistry([readStoredOutputTool()]);
  const gate = registry.approvalFor(STORED_OUTPUT_TOOL);

  assert(registry.has(STORED_OUTPUT_TOOL), 'the tool is registered');
  assert(gate.required === false, 're-fetching an output needs no approval');
  assert(gate.risk === 'read', 'it is a read');
});
