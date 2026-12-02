import type { Approval, ToolCallRecord, ToolContext } from './types.ts';

/**
 * Phase 0, step 3's table, written.
 *
 * The registry hands every call to `ToolContext.recordToolCall`; this module is
 * the production sink. It is the only place that knows the `tool_calls` column
 * names, and it takes a narrow writer port so the insert can be tested without
 * Supabase.
 */

/** The one write this module needs from a Supabase client. */
export interface ToolCallWriter {
  from(table: 'tool_calls'): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
  };
}

/**
 * Turn the registry's record into a `tool_calls` row.
 *
 * The row carries `input.hash`, never the input: a call refused for carrying a
 * card number must not become the place that card number is stored. A failure
 * has no output, so its reason goes in `output` as `{ error }`; the table has no
 * separate error column and Phase 0 does not reshape it.
 */
export function toolCallLogger(writer: ToolCallWriter): (record: ToolCallRecord) => Promise<void> {
  return async (record) => {
    const { error } = await writer.from('tool_calls').insert({
      run_id: record.runId,
      owner_id: record.ownerId,
      tool: record.tool,
      risk: record.risk,
      ok: record.ok,
      duration_ms: record.durationMs,
      input: { hash: record.inputHash },
      output: record.error === null ? null : { error: record.error },
    });

    if (error) throw new Error(`the run log refused the row: ${error.message}`);
  };
}

/** A context whose every registry call lands in `tool_calls`. */
export function loggedToolContext(
  writer: ToolCallWriter,
  base: {
    ownerId: string;
    runId: string;
    approval?: Approval;
    maxOutputChars?: number;
    log?: ToolContext['log'];
  },
): ToolContext {
  return { ...base, recordToolCall: toolCallLogger(writer) };
}
