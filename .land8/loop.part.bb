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
  /** Where `tool_calls` rows come from. The loop only forwards it. */
  toolLog?: (record: ToolCallRecord) => void | Promise<void>;
}

