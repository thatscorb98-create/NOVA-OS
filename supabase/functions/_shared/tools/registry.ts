import { APPROVAL_RISKS, findForbiddenSecrets, outcomePromiseIn } from './rules.ts';
import type {
  ModelToolDefinition,
  Risk,
  Tool,
  ToolCallRecord,
  ToolContext,
  ToolResult,
} from './types.ts';
import { validateInput } from './validate.ts';

/**
 * Phase 0, step 2: the registry.
 *
 * One place to register a capability, and one place that runs it. The registry
 * owns the guarantees the roadmap asks for:
 *
 *   1. the input is validated against the tool's schema before it runs;
 *   2. the company rules in `rules.md` are enforced here, not in a prompt — a
 *      spend or external_send call cannot run without an approval for that
 *      exact tool, and neither can a `write` tool that declares
 *      `requiresApproval` (the two tools that record money state do); a call
 *      that would carry a password, a card number or a promised outcome is
 *      refused before the approval is even offered;
 *   3. a failure becomes a structured `{ ok: false, error }`, never a throw
 *      into the agent loop;
 *   4. output is capped, so one tool cannot flood the model's context.
 *
 * Every call — refused, failed or finished — is also handed to the run log
 * through `ctx.recordToolCall` when the loop supplies a `runId`; `logging.ts`
 * turns that into a `tool_calls` row. The row carries a fingerprint of the
 * input, never the input: a call refused for carrying a card number must not
 * become the place that card number is stored.
 */

const NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const DEFAULT_MAX_OUTPUT_CHARS = 8000;
const MAX_LOGGED_ERROR = 500;

/** Risks whose inputs are scanned for secrets: the ones that leave the company. */
const SECRET_SCANNED_RISKS: ReadonlySet<Risk> = new Set<Risk>(['external_send', 'spend']);

export interface ToolRegistry {
  register(tool: Tool): void;
  has(name: string): boolean;
  get(name: string): Tool | undefined;
  size(): number;
  /** What the model is shown. */
  definitions(): ModelToolDefinition[];
  /**
   * What the approval gate needs to know before a call runs. The registry owns
   * this decision — the loop only asks it, so the two cannot disagree about
   * which tools pause a run.
   */
  approvalFor(name: string): { required: boolean; risk: Risk | null };
  run(name: string, input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

function capOutput(value: unknown, maxChars: number): unknown {
  let text: string;
  try {
    text = JSON.stringify(value) ?? 'null';
  } catch {
    return { truncated: true, chars: 0, preview: '[output could not be serialised]' };
  }

  if (text.length <= maxChars) return value;

  return {
    truncated: true,
    chars: text.length,
    preview: text.slice(0, maxChars),
  };
}

/** FNV-1a, 32-bit: stable across a run and one-way enough not to leak input. */
function fingerprint(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? 'null';
  } catch {
    text = '[input could not be serialised]';
  }

  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function createToolRegistry(initial: Tool[] = []): ToolRegistry {
  const tools = new Map<string, Tool>();

  async function logCall(
    ctx: ToolContext,
    entry: Omit<ToolCallRecord, 'runId' | 'ownerId'>,
  ): Promise<void> {
    if (!ctx.runId || !ctx.recordToolCall) return;

    try {
      await ctx.recordToolCall({ runId: ctx.runId, ownerId: ctx.ownerId, ...entry });
    } catch (error) {
      // A missing log line must not turn a finished call into a failure.
      await ctx.log?.('error', `the run log could not record "${entry.tool}"`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const registry: ToolRegistry = {
    register(tool: Tool): void {
      if (!NAME_PATTERN.test(tool.name)) {
        throw new Error(`Tool name "${tool.name}" must be snake_case (a-z, 0-9, _), 2-64 characters.`);
      }
      if (tools.has(tool.name)) {
        throw new Error(`Tool "${tool.name}" is already registered.`);
      }
      if (tool.description.trim().length < 20) {
        throw new Error(`Tool "${tool.name}" needs a description written for the model.`);
      }
      tools.set(tool.name, tool);
    },

    has(name: string): boolean {
      return tools.has(name);
    },

    get(name: string): Tool | undefined {
      return tools.get(name);
    },

    size(): number {
      return tools.size;
    },

    definitions(): ModelToolDefinition[] {
      return [...tools.values()].map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    },

    approvalFor(name: string): { required: boolean; risk: Risk | null } {
      const tool = tools.get(name);
      if (!tool) return { required: false, risk: null };

      return {
        required: APPROVAL_RISKS.has(tool.risk) || tool.requiresApproval === true,
        risk: tool.risk,
      };
    },

    async run(name: string, input: unknown, ctx: ToolContext): Promise<ToolResult> {
      const startedAt = Date.now();

      const finish = async (result: ToolResult, risk: Risk | null): Promise<ToolResult> => {
        const failure = result.ok ? null : (result.error ?? 'failed without a reason');
        await logCall(ctx, {
          tool: name,
          risk,
          ok: result.ok,
          error: failure === null ? null : failure.slice(0, MAX_LOGGED_ERROR),
          durationMs: Date.now() - startedAt,
          inputHash: fingerprint(input),
        });
        return result;
      };

      const tool = tools.get(name);
      if (!tool) {
        return await finish({ ok: false, output: null, error: `unknown tool: ${name}` }, null);
      }

      const issues = validateInput(tool.inputSchema, input);
      if (issues.length > 0) {
        return await finish(
          { ok: false, output: null, error: `invalid input: ${issues.join('; ')}` },
          tool.risk,
        );
      }

      // rules.md v1, rule 3: a secret never leaves the company through a tool,
      // approved or not. Refused before the approval gate so the owner is never
      // asked to approve a card number.
      if (SECRET_SCANNED_RISKS.has(tool.risk)) {
        const secrets = findForbiddenSecrets(input);
        if (secrets.length > 0) {
          return await finish({
            ok: false,
            output: null,
            error: `rules.md refuses this call: it carries ${secrets.join(', ')}. Payment details, passwords and government ids are never entered by the agent.`,
          }, tool.risk);
        }
      }

      const approvalOnly = APPROVAL_RISKS.has(tool.risk) || tool.requiresApproval === true;
      if (approvalOnly) {
        const approved = ctx.approval?.tool === name && typeof ctx.approval.id === 'string' && ctx.approval.id.length > 0;
        if (!approved) {
          return await finish({
            ok: false,
            output: null,
            error: `approval required: "${name}" (${tool.risk}) needs an approved call for this exact tool.`,
          }, tool.risk);
        }
      }

      // rules.md v1, rule 4: fixed scope only. An approved send still may not
      // promise a ranking or a revenue figure.
      if (tool.risk === 'external_send') {
        const promise = outcomePromiseIn(input);
        if (promise) {
          return await finish({
            ok: false,
            output: null,
            error: `rules.md refuses this send: it promises an outcome ("${promise}"). Fixed-scope services only.`,
          }, tool.risk);
        }
      }

      let result: ToolResult;
      try {
        const ran = await tool.run(input as Record<string, unknown>, ctx);
        if (!ran.ok) {
          result = {
            ok: false,
            output: null,
            error: ran.error ?? `"${name}" failed without a reason.`,
          };
        } else {
          const limit = tool.maxOutputChars ?? ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
          result = { ok: true, output: capOutput(ran.output, limit) };
        }
      } catch (error) {
        result = {
          ok: false,
          output: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }

      return await finish(result, tool.risk);
    },
  };

  for (const tool of initial) registry.register(tool);
  return registry;
}
