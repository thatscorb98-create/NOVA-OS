import { readStoredOutputTool } from '../agent/context.ts';
import { writePlanTool } from '../agent/planning.ts';
import { HANDLERS } from '../jobs.ts';
import { adminClient } from '../supabase.ts';
import { searchBusinesses } from '../providers/search.ts';
import { fetchPageEvidence } from '../providers/website.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { AdminLike } from './core.ts';
import { createCoreTools } from './core.ts';
import { createHandlerTools } from './handler-tools.ts';
import { toolCallLogger, type ToolCallWriter } from './logging.ts';
import { createToolRegistry, type ToolRegistry } from './registry.ts';
import type { Approval, ToolContext } from './types.ts';

/**
 * The only file in `tools/` that knows about the real world.
 *
 * `core.ts` and `handler-tools.ts` stay dependency-free so they can be tested
 * offline; this adapter binds them to the service-role client, the two
 * providers and the worker's handler map. Called once per invocation, next to
 * the existing handler setup.
 */
export function agentToolRegistry(admin: SupabaseClient = adminClient()): ToolRegistry {
  const registry = createToolRegistry();

  const tools = createCoreTools({
    // The real client is structurally a superset of what the tools need; the
    // tools only touch `from().insert().select()` and `rpc()`.
    admin: admin as unknown as AdminLike,
    search: searchBusinesses,
    fetchPage: fetchPageEvidence,
  });

  for (const tool of tools) registry.register(tool);

  // The run's scratchpad (phase 1 step 4). It is a real tool so the plan is
  // validated, risk-classed and logged like every other call; the loop holds the
  // plan it returns and re-reads it every five steps.
  registry.register(writePlanTool());

  // Phase 1 step 5's re-fetch path: a tool output too large to inline is stored
  // under a reference id, and this is the only way the model can read it back.
  // Without an output store it refuses honestly instead of inventing content.
  registry.register(readStoredOutputTool());

  // The worker's 25 job handlers, so work that used to be reachable only by
  // queueing a job is now callable — and logged — through the registry.
  for (const tool of createHandlerTools({ admin, handlers: HANDLERS })) registry.register(tool);

  return registry;
}

/**
 * A tool context whose every call is written to `tool_calls`. Phase 1's loop
 * builds one per run; until then this is how a caller opts into the run log.
 */
export function coreToolContext(
  admin: SupabaseClient = adminClient(),
  base: {
    ownerId: string;
    runId: string;
    approval?: Approval;
    maxOutputChars?: number;
    log?: ToolContext['log'];
  },
): ToolContext {
  return { ...base, recordToolCall: toolCallLogger(admin as unknown as ToolCallWriter) };
}
