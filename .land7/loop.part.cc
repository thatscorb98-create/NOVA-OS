 *   5. tool calls through the registry, results appended to the context.
 *
 * A cap is never continued past: the guard stops the run and this returns
 * `stopped`. The loop has no `continue` path that skips a refusal.
 */
export async function runAgentLoop(input: RunAgentInput): Promise<LoopOutcome> {
  const limits = input.limits ?? DEFAULT_COST_LIMITS;
  const { deps } = input;
  const { runId, ownerId } = input.run;

  const system = buildSystemPrompt();
  const messages: AgentMessage[] = [{ role: 'user', content: input.run.goal }];

  let steps = input.run.steps;
  let tokensIn = input.run.tokensIn;
  let tokensOut = input.run.tokensOut;
  let costUsd = 0;

  const outcome = (
    status: LoopOutcome['status'],
    extra: Pick<LoopOutcome, 'summary' | 'stopReason' | 'detail'>,
  ): LoopOutcome => ({ status, steps, tokensIn, tokensOut, ...extra });

  for (;;) {
    // 1. Kill switch: a run stopped between steps stays stopped.
    const current = await deps.runs.load({ runId, ownerId });

    if (!current) {
      return outcome('failed', {
        summary: '',
        stopReason: null,
        detail: `Run ${runId} could not be loaded, so the loop did not take another step.`,
      });
    }

    if (current.status !== 'running' && current.status !== 'waiting_approval') {
      return outcome('stopped', {
        summary: '',
        stopReason: 'run_closed',
        detail: `Run ${runId} is ${current.status}; the loop stopped without another step.`,
      });
    }

    // 2. The guard: run caps first, then today's spend.
    const usage: RunUsage = {
      runId,
      ownerId,
      status: current.status,
      steps,
      tokensIn,
      tokensOut,
    };
    const request: AgentModelRequest = {
      system,
      messages: [...messages],
      tools: deps.registry.definitions(),
    };

    const guard = await guardModelCall({
      store: deps.store,
      run: usage,
      limits,
      estimateCents: deps.model.estimateCents(request),
    });

    if (!guard.allowed) {
      return outcome('stopped', {
        summary: '',
        stopReason: guard.reason,
        detail: guard.detail,
      });
    }

    // 3. The model.
    const answered = await deps.model.call(request);

    if (!answered.ok) {
      // `ai_reserve` can refuse the day after the guard allowed it, and the
      // kill switch can be switched off mid-run. Both stop the run.
      if (answered.reason === 'daily_cap' || answered.reason === 'kill_switch') {
        await deps.store.stopRun({
          runId,
          ownerId,
          reason: `${answered.reason}: ${answered.detail}`,
        });
        return outcome('stopped', {
          summary: '',
          stopReason: answered.reason,
          detail: answered.detail,
        });
      }

      await deps.steps.logStep({
        runId,
        ownerId,
        idx: steps,
        kind: 'note',
        content: { refused: answered.reason, detail: answered.detail },
      });
      steps += 1;

      await deps.steps.finishRun({
        runId,
        ownerId,
        status: 'failed',
        summary: answered.detail,
        tokensIn,
        tokensOut,
        costUsd,
      });

      return outcome('failed', {
        summary: '',
        stopReason: null,
        detail: answered.detail,
      });
    }

    const reply = answered.reply;
    tokensIn += Math.max(0, reply.tokensIn);
    tokensOut += Math.max(0, reply.tokensOut);
    costUsd += Math.max(0, reply.costUsd ?? 0);

    // 4. The step row.
    await deps.steps.logStep({
      runId,
      ownerId,
      idx: steps,
      kind: 'model',
      content: { text: reply.text, tools: reply.toolCalls.map((call) => call.name) },
    });
    steps += 1;

    if (reply.toolCalls.length === 0) {
      await deps.steps.finishRun({
        runId,
        ownerId,
        status: 'done',
        summary: reply.text,
        tokensIn,
        tokensOut,
        costUsd,
      });

