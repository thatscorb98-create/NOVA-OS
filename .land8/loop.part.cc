export interface RunAgentInput {
  run: AgentRun;
  deps: AgentDeps;
  limits?: CostLimits;
  /** Per-call output cap for tool results, in characters. */
  maxOutputChars?: number;
  /**
   * Resume a run that paused on this approval instead of starting a step. The
   * stored conversation is loaded, the owner's decision is applied, and the
   * loop continues from the call that was waiting.
   */
  resume?: { approvalId: string };
}

/** `kill_switch` is a stop the guard does not model, so it is named here. */
export type LoopStop = StopReason | 'kill_switch';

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
