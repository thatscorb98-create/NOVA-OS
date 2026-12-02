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

