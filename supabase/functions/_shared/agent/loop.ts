/**
 * Phase 1, steps 1 and 2: the single agent loop, with approval gating.
 *
 * One run, one goal, one step at a time:
 *
 *   load the run -> guard the model call -> call the model -> log the step ->
 *   run the tool calls -> repeat, until the model answers without a tool call,
 *   a cap is hit, a gated call pauses the run, or it is stopped somewhere else.
 *
 * The system prompt is built by `buildSystemPrompt()` in `prompt.ts`, in the
 * roadmap's order: identity and mission, the hard rules from `rulesPrompt()`, the
 * company state the caller loaded, the guidance for the tools this run really
 * has, and the output contract. The rulebook the registry enforces in code is the
 * rulebook the model reads — there is one text, not two.
 *
 * Every step passes `guardModelCall` before the model is called: the run's own
 * caps (steps, tokens) and the owner's daily cap. A refusal there stops the run
 * with a stored reason and the loop returns `stopped`. The guard is the cheap
 * check, not the authority: `ai_reserve` still re-checks under its lock, and a
 * model adapter that reports `daily_cap` from that ledger stops the run here in
 * exactly the same way.
 *
 * A call the registry puts behind an approval (`external_send`, `spend`, or a
 * `write` that declares `requiresApproval`) never runs on the model's decision.
 * The loop stores the exact call, moves the run to `waiting_approval` and
 * returns with the approval id; the conversation is stored first, as a `note`
 * step, so the decision has something to resume from. Calling again with
 * `resume: { approvalId }` loads that conversation and the owner's decision:
 * `approved` runs the model's call once with the approval attached, `edited`
 * runs the owner's input, `rejected` runs nothing and tells the model so, and a
 * `pending` decision re-reports the pause without taking a step. The registry's
 * own gate stays in place either way, so a call without an approval for that
 * exact tool cannot execute even if the loop asked.
 *
 * Planning (step 4): a step is one model call, which is the roadmap's unit for
 * "use the cheapest model for routine steps" — not a log row, because a turn's
 * model row and its tool rows are one step between them. A run may take three
 * steps without a plan and no more: the fourth may only write one, and every
 * other call in it is refused with a tool result and a logged row. A plan is
 * shown to the model again five steps later, and a written plan is recorded as
 * a `note` step and recovered from the stored conversation on a resume.
 * Enforcement only applies when the registry carries `write_plan`.
 *
 * Context management (step 5): the last few steps stay in full and older ones
 * are replaced by a deterministic summary, which is also recorded as a `note`
 * step; a tool result too large to inline is stored under a reference id and
 * read back in windows through `read_stored_output`; and every model call names
 * its tier, so routine steps go to the cheapest model while planning and a run
 * that is writing its deliverable are escalated.
 *
 * What this deliberately does not do yet, so nothing here overstates it:
 *
 *   * a Supabase adapter for the conversation and output stores — both are
 *     ports here and land with the worker wiring;
 *   * model-written summaries: compaction is deterministic and free, so it can
 *     only restate what the messages say;
 *   * a real model transport and tool-calling adapter (no `NIM_API_KEY` exists
 *     in this environment, and the adapter belongs with the gateway wiring);
 *   * the Expo approval cards that decide a pause, and the edge function that
 *     resumes one (step 6). This file proves the pause and the three decisions
 *     against its ports; the Supabase adapters land with that wiring;
 *   * the repeated-action detector, which the roadmap lists as a Phase 1 risk
 *     mitigation rather than a numbered step.
 *
 * The loop owns no SQL and no provider key: everything it touches is a port, so
 * its tests run offline and the worker can drive the same function later.
 */

import { DEFAULT_COST_LIMITS, guardModelCall } from '../tools/cost_guard.ts';
import type { CostLimits, CostStore, RunUsage, StopReason } from '../tools/cost_guard.ts';
import type { ToolRegistry } from '../tools/registry.ts';
import { buildSystemPrompt, type CompanySnapshot } from './prompt.ts';
import {
  compactMessages,
  inlineToolResult,
  storedOutputNote,
  tierForStep,
  unstoredOutputNote,
  type ModelTier,
  type ToolOutputStore,
} from './context.ts';
import {
  isPlanCall,
  PLAN_AFTER_STEPS,
  PLAN_MAX_NUDGES,
  PLAN_REREAD_EVERY,
  PLAN_TOOL,
  planFromToolOutput,
  planLines,
  planRequiredError,
  planReviewMessage,
  recoverPlan,
  type RunPlan,
} from './planning.ts';
import type {
  Approval,
  ModelToolDefinition,
  Risk,
  ToolCallRecord,
  ToolResult,
} from '../tools/types.ts';

export { buildSystemPrompt };
export type { CompanySnapshot };

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** One message in the running conversation. `toolCallId` ties a result to its call. */
export interface AgentMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  /** Set on a tool result; a context summary names the tool that produced it. */
  toolName?: string;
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
  /**
   * Which model class this step needs. The adapter maps it to a model id: the
   * cheapest one for `routine`, the stronger one for `escalated`.
   */
  tier: ModelTier;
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
  /**
   * Moves a paused run back to `running`, once the owner's decision is in.
   * The only writer of that transition on this side; a run is never stepped
   * while it is `waiting_approval` without this.
   */
  restart(input: { runId: string; ownerId: string }): Promise<void>;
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
  /** Where a paused action waits for the owner, and how its decision is read. */
  approvals: ApprovalPort;
  /** Stores the conversation so a paused run can resume where it stopped. */
  context: RunContextPort;
  /**
   * Stores a tool output too large to inline, so the model can re-fetch it by
   * reference id. Optional: without it the result is still capped and says the
   * rest was not kept.
   */
  outputs?: ToolOutputStore;
  /** Where `tool_calls` rows come from. The loop only forwards it. */
  toolLog?: (record: ToolCallRecord) => void | Promise<void>;
}

export interface RunAgentInput {
  run: AgentRun;
  deps: AgentDeps;
  limits?: CostLimits;
  /** Per-call output cap for tool results, in characters. */
  maxOutputChars?: number;
  /**
   * The company state the prompt describes, read before the run starts. Null or
   * absent means none was loaded: the prompt says so and forbids guessing rather
   * than inventing offers, prices or pipeline counts.
   */
  company?: CompanySnapshot | null;
  /**
   * The run is producing written text (a draft, report or outreach), so its
   * steps are escalated; without it every step after planning is routine.
   */
  writing?: boolean;
  /**
   * Resume a run that paused on this approval instead of starting a step. The
   * stored conversation is loaded, the owner's decision is applied, and the
   * loop continues from the call that was waiting.
   */
  resume?: { approvalId: string };
}

/**
 * `kill_switch` and `plan_required` are stops the guard does not model, so they
 * are named here.
 */
export type LoopStop = StopReason | 'kill_switch' | 'plan_required';

export interface LoopOutcome {
  status: 'done' | 'stopped' | 'failed' | 'waiting_approval';
  steps: number;
  summary: string;
  stopReason: LoopStop | null;
  detail: string | null;
  tokensIn: number;
  tokensOut: number;
  /** The approval a paused run is waiting on. Null unless `waiting_approval`. */
  approvalId: string | null;
}

// ---------------------------------------------------------------------------
// Approvals and resuming
// ---------------------------------------------------------------------------

/** One paused action: the exact call and the owner's decision on it. */
export interface ApprovalRecord {
  approvalId: string;
  status: 'pending' | 'approved' | 'edited' | 'rejected';
  /** The call exactly as the model asked for it. */
  call: AgentToolCall;
  risk: Risk | null;
  /** The input the owner changed; only set when `status` is `edited`. */
  editedInput: unknown | null;
}

/**
 * The pause and its decision.
 *
 * `request` writes the `approvals` row with the exact call and moves the run to
 * `waiting_approval` — both in one step, so a run can never wait without a
 * card to decide. `load` reads the owner's decision back when an edge function
 * resumes the loop. The app is the only writer of the decision.
 */
export interface ApprovalPort {
  request(input: {
    runId: string;
    ownerId: string;
    call: AgentToolCall;
    risk: Risk | null;
  }): Promise<{ approvalId: string }>;
  load(input: {
    runId: string;
    ownerId: string;
    approvalId: string;
  }): Promise<ApprovalRecord | null>;
}

/**
 * The conversation a paused run resumes from.
 *
 * Without it, approving a card would run one tool call and then continue with
 * no idea what the run was doing. It is stored as one `note` step row, so it
 * counts as a step and lives in the same log as the rest of the run. Context
 * compaction (step 5) will replace this with summaries; step 2 stores the
 * whole conversation because there is nothing else to resume from yet.
 */
export interface RunContextPort {
  save(input: {
    runId: string;
    ownerId: string;
    idx: number;
    messages: AgentMessage[];
  }): Promise<void>;
  load(input: {
    runId: string;
    ownerId: string;
  }): Promise<{ messages: AgentMessage[]; nextIdx: number } | null>;
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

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

  const definitions = deps.registry.definitions();
  /** Planning is only enforced when the run actually has the scratchpad tool. */
  const hasPlanTool = definitions.some((definition) => definition.function.name === PLAN_TOOL);

  // The prompt describes the tools this run really has and how each is gated.
  const system = buildSystemPrompt({
    company: input.company ?? null,
    tools: definitions.map((definition) => {
      const gate = deps.registry.approvalFor(definition.function.name);
      return {
        name: definition.function.name,
        description: definition.function.description,
        risk: gate.risk,
        approvalRequired: gate.required,
      };
    }),
  });
  const messages: AgentMessage[] = [];
  const outputs = deps.outputs;

  /**
   * Re-sends one tool result to the model. A result over the inline cap is
   * stored under a reference id; when no store is wired the message says so
   * rather than pretending the rest is still reachable.
   */
  const appendToolResult = async (call: AgentToolCall, result: ToolResult): Promise<void> => {
    const inline = inlineToolResult(result);
    let content = inline.content;

    if (inline.oversized) {
      if (!outputs) {
        content = `${content}\n${unstoredOutputNote(inline.full.length)}`;
      } else {
        try {
          const { ref } = await outputs.save({
            runId,
            ownerId,
            callId: call.id,
            tool: call.name,
            text: inline.full,
          });
          content = `${content}\n${storedOutputNote(ref, inline.full.length)}`;
        } catch (error) {
          content = `${content}\n${unstoredOutputNote(
            inline.full.length,
            error instanceof Error ? error.message : String(error),
          )}`;
        }
      }
    }

    messages.push({ role: 'tool', content, toolCallId: call.id, toolName: call.name });
  };

  let steps = input.run.steps;
  let tokensIn = input.run.tokensIn;
  let tokensOut = input.run.tokensOut;
  let costUsd = 0;
  /** The plan this run is holding, and how often it has been asked for one. */
  let plan: RunPlan | null = null;
  let planNudges = 0;
  /**
   * Steps of work: one model call each, which is what the plan threshold
   * counts. `steps` below is the log row index instead, and a turn's model row
   * plus its tool rows are several rows but one step.
   */
  let planSteps = 0;

  const outcome = (
    status: LoopOutcome['status'],
    extra: Pick<LoopOutcome, 'summary' | 'stopReason' | 'detail'> & { approvalId?: string },
  ): LoopOutcome => {
    const { approvalId = null, ...rest } = extra;
    return { status, steps, tokensIn, tokensOut, approvalId, ...rest };
  };

  /** Runs one call, logs its `tool` row and re-sends its result to the model. */
  const runTool = async (call: AgentToolCall, approval?: Approval): Promise<void> => {
    const result = await deps.registry.run(call.name, call.input, {
      ownerId,
      runId,
      maxOutputChars: input.maxOutputChars,
      recordToolCall: deps.toolLog,
      readStoredOutput: outputs ? (ref) => outputs.read({ runId, ownerId, ref }) : undefined,
      approval,
    });

    await deps.steps.logStep({
      runId,
      ownerId,
      idx: steps,
      kind: 'tool',
      content: { tool: call.name, ok: result.ok, error: result.error ?? null },
    });
    steps += 1;

    // A written plan is held by the loop and recorded in the run log, so it
    // survives a pause (the conversation carries it) and is visible later.
    if (hasPlanTool && isPlanCall(call) && result.ok) {
      const written = planFromToolOutput(result.output);

      if (written) {
        const previous = plan;
        plan = {
          text: written,
          lines: planLines(written),
          writtenAtStep: planSteps,
          readAtStep: planSteps,
          revisions: (previous?.revisions ?? 0) + 1,
        };

        await deps.steps.logStep({
          runId,
          ownerId,
          idx: steps,
          kind: 'note',
          content: {
            plan: plan.lines,
            // The run's step count (model calls), not the row index.
            at_step: planSteps,
            replaced: previous !== null,
            revisions: plan.revisions,
          },
        });
        steps += 1;
      }
    }

    await appendToolResult(call, result);
  };

  if (input.resume) {
    // A paused run: everything it needs comes from the log, not from memory.
    const saved = await deps.context.load({ runId, ownerId });

    if (!saved || saved.messages.length === 0) {
      return outcome('failed', {
        summary: '',
        stopReason: null,
        detail: `Run ${runId} has no stored conversation, so approval ${input.resume.approvalId} cannot resume it.`,
      });
    }

    const approval = await deps.approvals.load({
      runId,
      ownerId,
      approvalId: input.resume.approvalId,
    });

    if (!approval) {
      return outcome('failed', {
        summary: '',
        stopReason: null,
        detail: `Approval ${input.resume.approvalId} could not be loaded, so the run stays paused.`,
      });
    }

    if (approval.status === 'pending') {
      return outcome('waiting_approval', {
        summary: '',
        stopReason: null,
        detail: `Approval ${approval.approvalId} is still waiting for the owner, so the run was not stepped.`,
        approvalId: approval.approvalId,
      });
    }

    messages.push(...saved.messages);
    steps = Math.max(steps, saved.nextIdx);
    await deps.runs.restart({ runId, ownerId });

    if (approval.status === 'rejected') {
      const rejected: ToolResult = {
        ok: false,
        output: null,
        error: `the owner rejected "${approval.call.name}"; it was not run.`,
      };

      await deps.steps.logStep({
        runId,
        ownerId,
        idx: steps,
        kind: 'tool',
        content: { tool: approval.call.name, ok: false, error: rejected.error },
      });
      steps += 1;

      await appendToolResult(approval.call, rejected);
    } else {
      // `edited` runs the owner's input; `approved` runs the model's own, and
      // both carry the approval so the registry's gate can see this exact call
      // was decided by the owner.
      const call: AgentToolCall =
        approval.status === 'edited'
          ? { ...approval.call, input: approval.editedInput }
          : approval.call;

      await runTool(call, { id: approval.approvalId, tool: call.name });
    }
  } else {
    messages.push({ role: 'user', content: input.run.goal });
  }

  // One `assistant` message per step that started, stored with the conversation,
  // so a resumed run counts the steps it already took instead of starting from
  // zero and earning another three. The step a pause interrupted was one of
  // them — its model call happened — and its remaining call finishes above; the
  // loop's next turn is a step of its own and is counted at the end of it.
  planSteps = messages.filter((message) => message.role === 'assistant').length;

  // A resumed run recovers the plan from the conversation it stored, so it is
  // never asked for a plan it already wrote.
  if (hasPlanTool && plan === null) {
    const recovered = recoverPlan(messages);
    if (recovered) {
      plan = {
        text: recovered,
        lines: planLines(recovered),
        writtenAtStep: steps,
        readAtStep: steps,
        revisions: 1,
      };
    }
  }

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

    // 2. Planning: a plan due for its re-read is shown again before the model
    //    answers, so the run compares it with what it has actually found.
    const reviewDue =
      hasPlanTool && plan !== null && planSteps - plan.readAtStep >= PLAN_REREAD_EVERY;

    if (reviewDue && plan !== null) {
      messages.push({ role: 'user', content: planReviewMessage(plan, planSteps) });
      plan = { ...plan, readAtStep: planSteps };
    }

    // The tier for this step. Planning and re-planning are escalated, and so is
    // a run that is writing a deliverable; executing an existing plan is not.
    const tier = tierForStep({
      planning: hasPlanTool && (plan === null || reviewDue),
      writing: input.writing === true,
    });

    // 3. The guard: run caps first, then today's spend.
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
      tier,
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
      content: { text: reply.text, tools: reply.toolCalls.map((call) => call.name), tier },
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

    // 5. The tools. A run past three steps with no plan may only write one; a
    //    gated call pauses the run instead of running.
    let refusedForPlan = 0;

    for (const call of reply.toolCalls) {
      if (hasPlanTool && plan === null && planSteps >= PLAN_AFTER_STEPS && !isPlanCall(call)) {
        const refused: ToolResult = { ok: false, output: null, error: planRequiredError() };

        // The row index, not the step count: this refusal is what the feed
        // shows, and it costs a row like every other call.
        await deps.steps.logStep({
          runId,
          ownerId,
          idx: steps,
          kind: 'tool',
          content: { tool: call.name, ok: false, error: 'plan_required' },
        });
        steps += 1;

        await appendToolResult(call, refused);
        refusedForPlan += 1;
        continue;
      }

      const gate = deps.registry.approvalFor(call.name);

      if (gate.required) {
        const { approvalId } = await deps.approvals.request({
          runId,
          ownerId,
          call,
          risk: gate.risk,
        });

        // The conversation is stored before the pause, so the decision has
        // something to resume with. It counts as a step row of its own.
        await deps.context.save({ runId, ownerId, idx: steps, messages });
        steps += 1;

        return outcome('waiting_approval', {
          summary: reply.text,
          stopReason: null,
          detail: `"${call.name}" (${gate.risk ?? 'write'}) needs the owner's decision; the run is waiting as ${approvalId}.`,
          approvalId,
        });
      }

      await runTool(call);
    }

    if (refusedForPlan > 0) {
      planNudges += 1;

      if (planNudges >= PLAN_MAX_NUDGES) {
        return outcome('stopped', {
          summary: reply.text,
          stopReason: 'plan_required',
          detail: `Run ${runId} passed ${PLAN_AFTER_STEPS} steps without a plan after ${planNudges} requests, so it stopped instead of running unplanned.`,
        });
      }
    }

    // The turn is done, whatever it called: that was one step of work.
    planSteps += 1;

    // 6. Context: keep the last few steps in full and summarise the rest. The
    //    summary is recorded as a note step, so the scratchpad holds it too,
    //    and it carries the plan so a resumed run does not lose it.
    const compacted = compactMessages(messages, {
      plan: hasPlanTool ? plan?.text ?? null : null,
    });

    if (compacted.compacted) {
      messages.splice(0, messages.length, ...compacted.messages);

      await deps.steps.logStep({
        runId,
        ownerId,
        idx: steps,
        kind: 'note',
        content: {
          context_summary: compacted.summary,
          dropped_steps: compacted.droppedSteps,
          kept_steps: compacted.keptSteps,
          at_step: planSteps,
        },
      });
      steps += 1;
    }
  }
}
