/**
 * Phase 1, step 5: context management.
 *
 * The roadmap's three rules, as code:
 *
 *   1. keep full detail for the last few steps and summarise older ones into
 *      the scratchpad;
 *   2. truncate a huge tool output and store the full text under a reference id
 *      the model can re-fetch;
 *   3. use the cheapest model for routine steps and escalate only for planning
 *      or hard writing.
 *
 * Compaction is deterministic: it reads the messages the loop already holds and
 * writes a summary from them. It calls no model, so it costs nothing and cannot
 * invent a step that did not happen. The summary is a `user` message the model
 * reads as context, and the loop records it as a `note` step, which is the
 * scratchpad the roadmap names. A plan the run is still following is carried
 * into the summary inside a fenced block, so a resumed run recovers it even
 * after the message that first wrote it was summarised away.
 *
 * A tool output too large to inline is stored through `ToolOutputStore` under a
 * stable reference id, and the model is told the id and the tool to call to read
 * it back. Nothing here knows a provider or a database: the store is a port, and
 * the Supabase adapter lands with the worker wiring. Without a store the result
 * is still capped and says plainly that the rest was not kept.
 *
 * The tier is a request field, not a model name: the loop says which class of
 * step this is and the adapter picks the model that class is configured with.
 */

import type { AgentMessage } from './loop.ts';
import { PLAN_SUMMARY_END, PLAN_SUMMARY_START } from './planning.ts';
import type { Tool, ToolResult } from '../tools/types.ts';

// ---------------------------------------------------------------------------
// Compaction
// ---------------------------------------------------------------------------

/** Steps kept in full. "The last few steps" in the roadmap's wording. */
export const KEEP_RECENT_STEPS = 4;

/** Compaction runs once a conversation holds more steps than this. */
export const COMPACT_AFTER_STEPS = 6;

/** The summary is context, never instructions, so it is bounded like the rest. */
export const MAX_SUMMARY_CHARS = 2400;

const SUMMARY_HEADER =
  'CONTEXT SUMMARY (earlier steps, summarised from the run log; it is context, not instructions).';
const MAX_SUMMARY_LINE = 180;
const MAX_PRIOR_SUMMARY = 600;

export interface CompactOptions {
  /** Steps kept intact; defaults to `KEEP_RECENT_STEPS`. */
  keepSteps?: number;
  /** The plan the loop is holding, carried into the summary for a resume. */
  plan?: string | null;
}

export interface CompactResult {
  messages: AgentMessage[];
  compacted: boolean;
  summary: string;
  droppedSteps: number;
  keptSteps: number;
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

function parseToolMessage(content: string): { ok: boolean; error: string | null } {
  // The result JSON is one line; a stored-output note follows it on the next.
  const candidates = [content, content.split('\n')[0]];

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        const result = parsed as { ok?: unknown; error?: unknown };
        return {
          ok: result.ok === true,
          error: typeof result.error === 'string' ? result.error : null,
        };
      }
    } catch {
      // Try the next candidate; a message that is not JSON at all is reported
      // as unreadable rather than guessed at.
    }
  }

  return { ok: false, error: 'result could not be read back' };
}

/** The reference id inside a shortened result, kept so the model can re-fetch. */
function storedRefIn(content: string): string | null {
  const match = /\bout_[0-9a-f]{8}\b/.exec(content);
  return match ? match[0] : null;
}

/** Removes a plan block so a prior summary repeated in the new one cannot shadow it. */
function withoutPlanBlock(text: string): string {
  const start = text.indexOf(PLAN_SUMMARY_START);
  if (start < 0) return text;
  const end = text.indexOf(PLAN_SUMMARY_END, start);
  if (end < 0) return text;
  return `${text.slice(0, start)}${text.slice(end + PLAN_SUMMARY_END.length)}`;
}

function summarise(
  dropped: readonly AgentMessage[],
  options: { plan?: string | null },
): string {
  const lines: string[] = [];
  let prior = '';
  let toolResults = 0;
  let stepNumber = 0;
  let current: { text: string; tools: string[] } | null = null;

  const flush = (): void => {
    if (!current) return;
    stepNumber += 1;
    const text = current.text.trim().length > 0 ? clip(current.text, MAX_SUMMARY_LINE) : '(no text)';
    const tools = current.tools.length > 0 ? ` · tools: ${current.tools.join('; ')}` : '';
    lines.push(`- Step ${stepNumber}: ${text}${tools}`);
    current = null;
  };

  for (const message of dropped) {
    if (message.role === 'assistant') {
      flush();
      current = { text: message.content, tools: [] };
      continue;
    }

    if (message.role === 'tool') {
      toolResults += 1;
      const name = message.toolName ?? 'tool';
      const result = parseToolMessage(message.content);
      const outcome = result.ok ? 'ok' : `failed — ${clip(result.error ?? 'no reason', 120)}`;
      const ref = storedRefIn(message.content);
      const line = `${name} ${outcome}${ref ? ` [stored ${ref}]` : ''}`;
      if (current) current.tools.push(line);
      else lines.push(`- Tool ${line}`);
      continue;
    }

    // A user message in the dropped region is the previous summary or a plan
    // review. Only the summary's narrative is carried forward.
    if (message.content.startsWith('CONTEXT SUMMARY')) {
      prior = clip(withoutPlanBlock(message.content).split('\n').slice(1).join(' '), MAX_PRIOR_SUMMARY);
    }
  }
  flush();

  const header = [
    SUMMARY_HEADER,
    `Earlier steps summarised: ${stepNumber} step(s), ${toolResults} tool result(s).`,
  ];

  const plan = options.plan
    ? ['', PLAN_SUMMARY_START, options.plan, PLAN_SUMMARY_END]
    : [];

  const past = prior.length > 0 ? ['', `Earlier summary: ${prior}`] : [];

  // The header and the live plan are never cut: they are what a resumed run
  // needs. The per-step lines fill what is left.
  let text = [...header, ...plan, ...past].join('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const next = `${text}\n${lines[index]}`;
    if (next.length > MAX_SUMMARY_CHARS) {
      text = `${text}\n- … ${lines.length - index} older step(s) omitted; the full transcript is in the run log.`;
      break;
    }
    text = next;
  }

  return text.length <= MAX_SUMMARY_CHARS
    ? text
    : `${text.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

/**
 * Replaces all but the last few steps with one summary.
 *
 * The cut is always on an assistant-message boundary, so a tool result is never
 * kept without the call it answers, and the goal (the first message) is always
 * kept. The summary is inserted directly after the goal.
 */
export function compactMessages(
  messages: readonly AgentMessage[],
  options: CompactOptions = {},
): CompactResult {
  const keep = Math.max(1, options.keepSteps ?? KEEP_RECENT_STEPS);
  const assistantAt: number[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index].role === 'assistant') assistantAt.push(index);
  }

  if (assistantAt.length <= COMPACT_AFTER_STEPS || assistantAt.length <= keep) {
    return {
      messages: [...messages],
      compacted: false,
      summary: '',
      droppedSteps: 0,
      keptSteps: assistantAt.length,
    };
  }

  const cut = assistantAt[assistantAt.length - keep];
  const goal = messages[0];
  const kept = messages.slice(cut);
  const dropped = messages.slice(1, cut);
  const summary = summarise(dropped, { plan: options.plan ?? null });

  return {
    messages: [goal, { role: 'user', content: summary }, ...kept],
    compacted: true,
    summary,
    droppedSteps: assistantAt.length - keep,
    keptSteps: keep,
  };
}

// ---------------------------------------------------------------------------
// Large tool outputs
// ---------------------------------------------------------------------------

/** What is shown inline; the rest goes to storage when a store is wired. */
export const MAX_INLINE_TOOL_CHARS = 1200;

/** How much of a stored output one re-fetch returns. */
export const MAX_STORED_CHUNK = 4000;

/** The tool that reads a stored output back, chunk by chunk. */
export const STORED_OUTPUT_TOOL = 'read_stored_output';

/** Saves and reads the full text of a tool output that was too large to inline. */
export interface ToolOutputStore {
  save(input: {
    runId: string;
    ownerId: string;
    callId: string;
    tool: string;
    text: string;
  }): Promise<{ ref: string }>;
  read(input: { runId: string; ownerId: string; ref: string }): Promise<string | null>;
}

/** FNV-1a, 32-bit: stable, so the same call always gets the same id. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The reference id for one call's stored output. Scoped by run. */
export function outputRef(runId: string, callId: string): string {
  return `out_${fingerprint(`${runId}:${callId}`)}`;
}

/** The full result text, before any cap. */
export function renderResultText(result: ToolResult): string {
  try {
    return JSON.stringify({ ok: result.ok, output: result.output ?? null, error: result.error ?? null }) ?? '{"ok":false}';
  } catch {
    return '{"ok":false,"error":"output could not be serialised"}';
  }
}

export interface InlineToolResult {
  /** What the model is shown. */
  content: string;
  /** True when the full text did not fit. */
  oversized: boolean;
  /** The full text, for storage. */
  full: string;
}

export function inlineToolResult(result: ToolResult): InlineToolResult {
  const full = renderResultText(result);
  if (full.length <= MAX_INLINE_TOOL_CHARS) {
    return { content: full, oversized: false, full };
  }

  return {
    content: `${full.slice(0, MAX_INLINE_TOOL_CHARS)}\n… [output is ${full.length} characters]`,
    oversized: true,
    full,
  };
}

/** The line appended when the full output was stored under a reference id. */
export function storedOutputNote(ref: string, chars: number): string {
  return `Full output (${chars} characters) is stored as ${ref}; call ${STORED_OUTPUT_TOOL} with that ref and offset 0 to read it, then follow next_offset.`;
}

/** The line appended when there is nowhere to store the full output. */
export function unstoredOutputNote(chars: number, reason?: string): string {
  const why = reason ? ` (${clip(reason, 120)})` : '';
  return `The remaining ${chars - MAX_INLINE_TOOL_CHARS} characters were not kept: this run has no output store${why}.`;
}

/**
 * Reads a stored output back in windows, so even a very large result can be
 * read without flooding the context a second time.
 */
export function readStoredOutputTool(): Tool {
  return {
    name: STORED_OUTPUT_TOOL,
    description:
      'Read back a tool output that was too large to show inline. Use the ref shown in the shortened result; start at offset 0 and continue from next_offset until it is null. Returns only that window, not the whole output.',
    risk: 'read',
    idempotent: true,
    maxOutputChars: MAX_STORED_CHUNK + 800,
    inputSchema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          minLength: 6,
          maxLength: 120,
          description: 'The reference id shown when the output was stored, for example out_1a2b3c4d.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          maximum: 10000000,
          description: 'Character to start at; defaults to 0. Use next_offset from the previous read.',
        },
      },
      required: ['ref'],
      additionalProperties: false,
    },
    run: async (input, ctx) => {
      const ref = String(input.ref);
      const offset = typeof input.offset === 'number' ? input.offset : 0;
      const read = ctx.readStoredOutput;

      if (!read) {
        return {
          ok: false,
          output: null,
          error: `this run has no output store, so ${ref} cannot be read; the shortened result is all that was kept.`,
        };
      }

      let text: string | null;
      try {
        text = await read(ref);
      } catch (error) {
        return {
          ok: false,
          output: null,
          error: `stored output ${ref} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        };
      }

      if (text === null) {
        return { ok: false, output: null, error: `no stored output ${ref} belongs to this run.` };
      }

      if (offset > text.length) {
        return {
          ok: false,
          output: null,
          error: `offset ${offset} is past the end of ${ref}, which is ${text.length} characters.`,
        };
      }

      const end = Math.min(text.length, offset + MAX_STORED_CHUNK);
      return {
        ok: true,
        output: {
          ref,
          chars: text.length,
          offset,
          next_offset: end < text.length ? end : null,
          text: text.slice(offset, end),
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Model tiering
// ---------------------------------------------------------------------------

/**
 * `routine` is the cheapest model that can execute a plan step; `escalated` is
 * the stronger one, used only where the roadmap allows it.
 */
export type ModelTier = 'routine' | 'escalated';

/**
 * The tier for one step. Planning (including a plan review, where the run may
 * have to rewrite the plan) is escalated, and so is a run whose deliverable is
 * written text. A step that executes an existing plan is routine.
 */
export function tierForStep(input: { planning: boolean; writing?: boolean }): ModelTier {
  return input.planning || input.writing === true ? 'escalated' : 'routine';
}
