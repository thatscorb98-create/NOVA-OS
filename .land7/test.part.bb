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
