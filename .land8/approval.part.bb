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
