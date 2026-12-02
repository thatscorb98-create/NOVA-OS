/**
 * Phase 1, step 1: the single agent loop — skeleton.
 *
 * One run, one goal, one step at a time:
 *
 *   load the run -> guard the model call -> call the model -> log the step ->
 *   run the tool calls -> repeat, until the model answers without a tool call,
 *   a cap is hit, or the run is stopped somewhere else.
 *
 * The system prompt is assembled from `rulesPrompt()`, so the rulebook the
 * registry enforces in code is also the rulebook the model reads — there is one
 * text, not two.
 *
 * Every step passes `guardModelCall` before the model is called: the run's own
 * caps (steps, tokens) and the owner's daily cap. A refusal there stops the run
 * with a stored reason and the loop returns `stopped`. The guard is the cheap
 * check, not the authority: `ai_reserve` still re-checks under its lock, and a
 * model adapter that reports `daily_cap` from that ledger stops the run here in
 * exactly the same way.
 *
 * What this step deliberately does not do yet, so nothing here overstates it:
 *
 *   * approvals do not pause the run (step 2). An `external_send`, `spend` or
 *     `requiresApproval` tool is refused by the registry, and the refusal is
 *     logged and handed back to the model like any other failure. The gate
 *     still runs, so the skeleton cannot execute one of those calls;
 *   * planning and context compaction (steps 4 and 5);
 *   * a real model transport and tool-calling adapter (no `NIM_API_KEY` exists
 *     in this environment, and the adapter belongs with the gateway wiring);
 *   * the repeated-action detector, which the roadmap lists as a Phase 1 risk
 *     mitigation rather than step 1 work.
 *
 * The loop owns no SQL and no provider key: everything it touches is a port, so
 * its tests run offline and the worker can drive the same function later.
 */

import { DEFAULT_COST_LIMITS, guardModelCall } from '../tools/cost_guard.ts';
import type { CostLimits, CostStore, RunUsage, StopReason } from '../tools/cost_guard.ts';
import type { ToolRegistry } from '../tools/registry.ts';
import { rulesPrompt } from '../tools/rules.ts';
import type { ModelToolDefinition, ToolCallRecord, ToolResult } from '../tools/types.ts';

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

const IDENTITY = [
  'You are Nova, the operating agent for Local Reach Workshop, a small studio that',
  'sells fixed-scope local marketing deliverables. You work for the owner, one run',
  'at a time, on exactly the goal you were given.',
].join(' ');

const WORKING_NOTES = [
  'HOW TO WORK',
  '- For a goal with more than three steps, plan first, then take one small verified step at a time.',
  '- Prefer a tool over a guess. Read a tool error instead of repeating the same call.',
  '- If a rule blocks you, stop and report it. Never look for a way around a rule.',
].join('\n');

const OUTPUT_CONTRACT = [
  'OUTPUT CONTRACT',
  'End the run with a short plain-text summary: what you did, what is blocked, what the owner must decide.',
].join('\n');

/**
 * The text a run's system prompt starts with. Deterministic and fixed: the same
 * goal produces the same prompt, so a run can be read back and understood later.
 */
export function buildSystemPrompt(): string {
  return [IDENTITY, '', rulesPrompt(), '', WORKING_NOTES, '', OUTPUT_CONTRACT].join('\n');
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** One message in the running conversation. `toolCallId` ties a result to its call. */
export interface AgentMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
}

/** A tool call the model asked for. `input` is validated by the registry. */
export interface AgentToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface AgentModelReply {
  /** Plain text. When there are no tool calls this becomes the run summary. */
  text: string;
  toolCalls: AgentToolCall[];
  tokensIn: number;
  tokensOut: number;
  /** What the adapter was charged, if it knows. Summed onto the run. */
  costUsd?: number;
}

export interface AgentModelRequest {
  system: string;
  messages: readonly AgentMessage[];
  tools: ModelToolDefinition[];
}

/**
 * Why a model call did not happen or did not return a reply. `daily_cap` and
 * `kill_switch` stop the run; the rest fail it with the reason recorded.
 */
export type AgentModelFailure =
  | 'daily_cap'
  | 'kill_switch'
  | 'budget_exhausted'
  | 'no_key'
  | 'transport'
  | 'schema';

export type AgentModelOutcome =
  | { ok: true; reply: AgentModelReply }
  | { ok: false; reason: AgentModelFailure; detail: string };

export interface AgentModelPort {
  /**
   * What the next call is expected to cost, in cents. Handed to
   * `guardModelCall`, which refuses the step if the daily cap would be crossed.
   */
  estimateCents(request: AgentModelRequest): number;
  call(request: AgentModelRequest): Promise<AgentModelOutcome>;
}

export interface AgentRun {
  runId: string;
  ownerId: string;
  goal: string;
  status: RunUsage['status'];
  /** Steps already in the run log. */
  steps: number;
  tokensIn: number;
  tokensOut: number;
}

/**
 * Re-reads the run row. Called once per step, so a Stop pressed in the app (or
 * a cap hit by a parallel worker) is obeyed before the next model call.
 */
export interface RunLoader {
  load(input: { runId: string; ownerId: string }): Promise<AgentRun | null>;
}

export type StepKind = 'model' | 'tool' | 'note';

/** The run log. `steps` rows for the feed, `finishRun` for the closing row. */
export interface StepWriter {
  logStep(input: {
    runId: string;
    ownerId: string;
    idx: number;
    kind: StepKind;
    content: Record<string, unknown>;
  }): Promise<void>;
  finishRun(input: {
    runId: string;
    ownerId: string;
    status: 'done' | 'failed';
    summary: string;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
  }): Promise<void>;
}

export interface AgentDeps {
  registry: ToolRegistry;
  /** The cost guard's port: reads today's spend and stops a run. */
  store: CostStore;
  runs: RunLoader;
  steps: StepWriter;
  model: AgentModelPort;
  /** Where `tool_calls` rows come from. The loop only forwards it. */
  toolLog?: (record: ToolCallRecord) => void | Promise<void>;
}

export interface RunAgentInput {
  run: AgentRun;
  deps: AgentDeps;
  limits?: CostLimits;
  /** Per-call output cap for tool results, in characters. */
  maxOutputChars?: number;
}

/** `kill_switch` is a stop the guard does not model, so it is named here. */
export type LoopStop = StopReason | 'kill_switch';

export interface LoopOutcome {
  status: 'done' | 'stopped' | 'failed';
  steps: number;
  summary: string;
  stopReason: LoopStop | null;
  detail: string | null;
  tokensIn: number;
  tokensOut: number;
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

/** A tool result is re-sent to the model; one call must not flood the context. */
const MAX_TOOL_RESULT_CHARS = 4000;

function renderToolResult(result: ToolResult): string {
  const text =
    JSON.stringify({ ok: result.ok, output: result.output ?? null, error: result.error ?? null }) ??
    '{"ok":false}';

  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;

  const kept = MAX_TOOL_RESULT_CHARS;
  return `${text.slice(0, kept)}… [truncated ${text.length - kept} characters]`;
}

/**
 * Runs one agent until it finishes, fails or is stopped.
 *
 * Order inside a step, fixed:
 *
 *   1. re-read the run — a run closed elsewhere is not stepped again;
 *   2. `guardModelCall` — run caps, then today's spend against the daily cap;
 *   3. the model call;
 *   4. the model step row, then one `tool` row per call;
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

      return outcome('done', { summary: reply.text, stopReason: null, detail: null });
    }

    messages.push({ role: 'assistant', content: reply.text });

    // 5. The tools, through the registry so every guarantee still applies.
    for (const call of reply.toolCalls) {
      const result = await deps.registry.run(call.name, call.input, {
        ownerId,
        runId,
        maxOutputChars: input.maxOutputChars,
        recordToolCall: deps.toolLog,
      });

      await deps.steps.logStep({
        runId,
        ownerId,
        idx: steps,
        kind: 'tool',
        content: { tool: call.name, ok: result.ok, error: result.error ?? null },
      });
      steps += 1;

      messages.push({
        role: 'tool',
        content: renderToolResult(result),
        toolCallId: call.id,
      });
    }
  }
}
