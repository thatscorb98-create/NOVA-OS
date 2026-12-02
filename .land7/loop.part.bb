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
