/**
 * Phase 1, step 4: planning behaviour.
 *
 * The roadmap's three rules, as code:
 *
 *   1. a goal that takes more than three steps must have a plan, written with
 *      the scratchpad tool (`write_plan`) before the run takes its fourth;
 *   2. the plan is re-read every five steps, and replaced when reality has
 *      changed since it was written;
 *   3. steps stay small and verifiable, which is what the plan is for.
 *
 * A step is one model call — the unit the roadmap uses when it prefers the
 * cheapest model for routine steps. It is not a log row: a turn's model row
 * and its tool rows are several rows but one step. The loop counts these
 * steps, so the threshold the model reads here and the one the loop enforces
 * are the same number in the same unit.
 *
 * The scratchpad lives in the run itself: `write_plan` validates and returns
 * the plan, the loop records it as a `note` step and keeps it in memory, and a
 * resumed run recovers it from the stored conversation — including from a
 * context summary, where the loop carries the plan in a fenced block so
 * compaction cannot lose it. There is no second database and no provider call
 * here — this module is pure, except for reading messages the loop already has.
 */

import type { AgentMessage, AgentToolCall } from './loop.ts';
import type { Tool } from '../tools/types.ts';

/** The scratchpad tool's name. The loop checks for exactly this tool. */
export const PLAN_TOOL = 'write_plan';

/**
 * The last step a run may take without a plan: the next one may only write it.
 * A step is one model call, which is what the loop counts.
 */
export const PLAN_AFTER_STEPS = 3;

/** The plan is re-read this many steps after it was written or last re-read. */
export const PLAN_REREAD_EVERY = 5;

/** How many times the loop asks for a missing plan before it stops the run. */
export const PLAN_MAX_NUDGES = 2;

export const MAX_PLAN_CHARS = 1200;
export const MAX_PLAN_LINES = 12;

/**
 * Marks the plan a context summary carries, so it survives compaction. The
 * fences keep it apart from the summary's own prose.
 */
export const PLAN_SUMMARY_MARKER = 'PLAN (still current, from the scratchpad):';
export const PLAN_SUMMARY_START = '<<<PLAN';
export const PLAN_SUMMARY_END = 'PLAN>>>';

/** A plan the loop is holding for the current run. */
export interface RunPlan {
  text: string;
  lines: string[];
  /** The step count (model calls) when it was written or last replaced. */
  writtenAtStep: number;
  /** The step count when it was last re-read and shown to the model. */
  readAtStep: number;
  /** 1 for the first plan, 2 after a replacement, and so on. */
  revisions: number;
}

/** The plan's lines, without blank lines. */
export function planLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The plan text inside a successful `write_plan` result, or null. */
export function planFromToolOutput(output: unknown): string | null {
  if (!output || typeof output !== 'object') return null;
  const plan = (output as { plan?: unknown }).plan;
  if (typeof plan !== 'string') return null;
  const trimmed = plan.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The plan inside a context summary, or null when the message has none. */
export function planFromSummary(content: string): string | null {
  const start = content.indexOf(PLAN_SUMMARY_START);
  if (start < 0) return null;
  const end = content.indexOf(PLAN_SUMMARY_END, start);
  if (end < 0) return null;
  const text = content.slice(start + PLAN_SUMMARY_START.length, end).trim();
  return text.length > 0 ? text : null;
}

/**
 * Recovers the last plan a paused run wrote, from the conversation it stored.
 *
 * The tool result is the record: `write_plan` returns the plan it accepted, and
 * the loop saves the whole conversation before it pauses. Context compaction
 * may have summarised that message away, so the fenced plan in a summary is
 * read too; a later plan in the conversation still wins, because messages are
 * read in order. The timestamps are not recoverable that way, so a resumed run
 * treats the plan as written at the step it resumed on — conservative, and
 * never a plan it did not have.
 */
export function recoverPlan(messages: readonly Pick<AgentMessage, 'role' | 'content'>[]): string | null {
  let found: string | null = null;

  for (const message of messages) {
    if (message.role === 'user') {
      const summarised = planFromSummary(message.content);
      if (summarised) found = summarised;
      continue;
    }
    if (message.role !== 'tool') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const result = parsed as { ok?: unknown; output?: unknown };
    if (result.ok !== true) continue;
    const plan = planFromToolOutput(result.output);
    if (plan) found = plan;
  }

  return found;
}

/** The message the loop injects when a plan is due for its five-step re-read. */
export function planReviewMessage(plan: RunPlan, step: number): string {
  return [
    `PLAN REVIEW at step ${step}. This run stored this plan when you wrote it:`,
    plan.text,
    'Compare it with what you have actually found since. If reality has changed, replace it with write_plan and say what changed. If not, take the next unfinished step.',
    'Keep each step small and verifiable; do not chain several unchecked actions.',
  ].join('\n');
}

/** The tool result a call gets when the run needed a plan and had none. */
export function planRequiredError(): string {
  return `this run has taken ${PLAN_AFTER_STEPS} steps without a plan. Call ${PLAN_TOOL} with a short plan (at most ${MAX_PLAN_LINES} lines) before any other tool; nothing else was run this turn.`;
}

/** The line the output contract adds about planning, once a plan tool exists. */
export function planningGuidance(): string {
  return `Write your plan with ${PLAN_TOOL} before the fourth step: once this run has taken ${PLAN_AFTER_STEPS} steps, only ${PLAN_TOOL} will run until a plan exists. Re-read it when the run asks; replace it when reality changed.`;
}

// ---------------------------------------------------------------------------
// The scratchpad tool
// ---------------------------------------------------------------------------

/**
 * The planning tool. It is a real registry tool — validated, risk-classed and
 * logged like every other call — and it keeps nothing of its own: the plan it
 * accepts comes back as its output, which is what the loop stores and re-reads.
 */
export function writePlanTool(): Tool {
  return {
    name: PLAN_TOOL,
    description:
      'Write or replace the short plan for this run: the remaining steps, one per line, each small enough to verify. The plan is re-read to you every five steps.',
    risk: 'write',
    idempotent: true,
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'string',
          minLength: 3,
          maxLength: MAX_PLAN_CHARS,
          description: 'The plan, one step per line.',
        },
        changed: {
          type: 'string',
          minLength: 1,
          maxLength: 300,
          description: 'What changed since the last plan, when replacing one.',
        },
      },
      required: ['plan'],
      additionalProperties: false,
    },
    run: async (input) => {
      const text = String(input.plan).trim();
      const lines = planLines(text);

      if (lines.length === 0) {
        return { ok: false, output: null, error: 'a plan needs at least one step' };
      }

      if (lines.length > MAX_PLAN_LINES) {
        return {
          ok: false,
          output: null,
          error: `a plan has at most ${MAX_PLAN_LINES} steps; keep the first ones concrete and add the rest when you get there`,
        };
      }

      const changed = typeof input.changed === 'string' ? input.changed.trim() : null;
      return { ok: true, output: { plan: lines.join('\n'), steps: lines.length, changed } };
    },
  };
}

/** True when this call is the scratchpad write. */
export function isPlanCall(call: Pick<AgentToolCall, 'name'>): boolean {
  return call.name === PLAN_TOOL;
}
