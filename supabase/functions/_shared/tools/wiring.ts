import { adminClient } from '../supabase.ts';
import { searchBusinesses } from '../providers/search.ts';
import { fetchPageEvidence } from '../providers/website.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { AdminLike } from './core.ts';
import { createCoreTools } from './core.ts';
import { toolCallLogger, type ToolCallWriter } from './logging.ts';
import { createToolRegistry, type ToolRegistry } from './registry.ts';
import type { Approval, ToolContext } from './types.ts';

/**
 * The only file in `tools/` that knows about the real world.
 *
 * `core.ts` stays dependency-free so it can be tested offline; this adapter
 * binds it to the service-role client and the two providers. Called once per
 * edge-function invocation, next to the existing handler setup.
 */
export function coreToolRegistry(admin: SupabaseClient = adminClient()): ToolRegistry {
  const registry = createToolRegistry();

  const tools = createCoreTools({
    // The real client is structurally a superset of what the tools need; the
    // tools only touch `from().insert().select()` and `rpc()`.
    admin: admin as unknown as AdminLike,
    search: searchBusinesses,
    fetchPage: fetchPageEvidence,
  });

  for (const tool of tools) registry.register(tool);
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
