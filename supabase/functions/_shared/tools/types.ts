/**
 * Phase 0, step 2: one tool interface.
 *
 * Every capability the agent can reach — old or new — is described by the same
 * shape: a snake_case name, a description written for the model, a JSON schema
 * validated before execution, a risk class, an idempotency flag and a `run`
 * that returns a structured result instead of throwing into the loop.
 *
 * This file has no imports on purpose. It is the contract, and the loop (Phase
 * 1) should depend on the contract rather than on any handler.
 */

/** How much damage a call can do. Drafted from the roadmap's four classes. */
export type Risk = 'read' | 'write' | 'external_send' | 'spend';

export type JsonType = 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';

/**
 * The subset of JSON Schema the validator enforces. Kept small on purpose: a
 * schema field the validator ignores is a promise the loop cannot keep.
 */
export interface JsonSchema {
  type?: JsonType;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  /** `false` rejects any field not listed in `properties`. */
  additionalProperties?: boolean;
}

/** A human decision attached to one specific tool call. */
export interface Approval {
  id: string;
  /** Must equal the tool being called; an approval for a different tool is not a pass. */
  tool: string;
}

/**
 * One line in the run log, handed to `ToolContext.recordToolCall` after every
 * registry call. It has no input or output field on purpose: the input is a
 * fingerprint, so a call refused for carrying a secret never stores the secret.
 */
export interface ToolCallRecord {
  runId: string;
  ownerId: string;
  tool: string;
  /** Null only when the call named a tool that is not registered. */
  risk: Risk | null;
  ok: boolean;
  error: string | null;
  durationMs: number;
  /** A stable fingerprint of the input, never the input itself. */
  inputHash: string;
}

export interface ToolContext {
  ownerId: string;
  /** Present only when the owner approved this exact tool call. */
  approval?: Approval;
  /** Per-call override of the output cap, in characters. */
  maxOutputChars?: number;
  /** The run this call belongs to; logging happens when this and `recordToolCall` are set. */
  runId?: string;
  /**
   * Reads a stored tool output by its reference id. Set by the agent loop when
   * it has an output store, so `read_stored_output` can re-fetch a result too
   * large to inline. Absent means nothing was stored for this run.
   */
  readStoredOutput?: (ref: string) => Promise<string | null>;
  /** Where every call is logged. Set by `loggedToolContext()`; the registry awaits it. */
  recordToolCall?: (record: ToolCallRecord) => void | Promise<void>;
  log?: (level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void | Promise<void>;
}

export interface ToolResult {
  ok: boolean;
  output: unknown;
  error?: string;
}

export interface Tool {
  /** snake_case, unique within a registry. */
  name: string;
  /** For the model: what it does, when to use it, what it returns, what can go wrong. */
  description: string;
  /** Validated before `run` is called, always. */
  inputSchema: JsonSchema;
  /** Drives the approval gate and, in Phase 1, the UI. */
  risk: Risk;
  /** True only when repeating the same call is harmless. */
  idempotent: boolean;
  /**
   * Set when a call must never run on the model's own decision even though its
   * risk class is `write` — money state, for example, which is not spending and
   * not an external send but is still not something to record unasked. The
   * registry treats it exactly like a spend or external_send call. Defaults to
   * false.
   */
  requiresApproval?: boolean;
  /** Optional per-tool cap; the registry also has a default. */
  maxOutputChars?: number;
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** The OpenAI-style function definition the model is given. */
export interface ModelToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
}
