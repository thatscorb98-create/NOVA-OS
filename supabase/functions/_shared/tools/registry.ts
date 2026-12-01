import type {
  ModelToolDefinition,
  Risk,
  Tool,
  ToolContext,
  ToolResult,
} from './types.ts';
import { validateInput } from './validate.ts';

/**
 * Phase 0, step 2: the registry.
 *
 * One place to register a capability, and one place that runs it. The registry
 * owns the four guarantees the roadmap asks for:
 *
 *   1. the input is validated against the tool's schema before it runs;
 *   2. a spend or external_send call cannot run without an approval for that
 *      exact tool — the repo's standing rule is enforced here, not in a prompt;
 *   3. a failure becomes a structured `{ ok: false, error }`, never a throw
 *      into the agent loop;
 *   4. output is capped, so one tool cannot flood the model's context.
 *
 * The registry does not write to the database. Recording calls into
 * `tool_calls` is step 3, once that table exists.
 */

const NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const DEFAULT_MAX_OUTPUT_CHARS = 8000;

/** Risks that always need a human approval for the exact call. */
const APPROVAL_RISKS: ReadonlySet<Risk> = new Set<Risk>(['external_send', 'spend']);

export interface ToolRegistry {
  register(tool: Tool): void;
  has(name: string): boolean;
  get(name: string): Tool | undefined;
  size(): number;
  /** What the model is shown. */
  definitions(): ModelToolDefinition[];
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

export function createToolRegistry(initial: Tool[] = []): ToolRegistry {
  const tools = new Map<string, Tool>();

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

    async run(name: string, input: unknown, ctx: ToolContext): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) {
        return { ok: false, output: null, error: `unknown tool: ${name}` };
      }

      const issues = validateInput(tool.inputSchema, input);
      if (issues.length > 0) {
        return { ok: false, output: null, error: `invalid input: ${issues.join('; ')}` };
      }

      if (APPROVAL_RISKS.has(tool.risk)) {
        const approved = ctx.approval?.tool === name && typeof ctx.approval.id === 'string' && ctx.approval.id.length > 0;
        if (!approved) {
          return {
            ok: false,
            output: null,
            error: `approval required: "${name}" is a ${tool.risk} tool and has no approved call.`,
          };
        }
      }

      try {
        const result = await tool.run(input as Record<string, unknown>, ctx);
        if (!result.ok) {
          return { ok: false, output: null, error: result.error ?? `"${name}" failed without a reason.` };
        }

        const limit = tool.maxOutputChars ?? ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
        return { ok: true, output: capOutput(result.output, limit) };
      } catch (error) {
        return {
          ok: false,
          output: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };

  for (const tool of initial) registry.register(tool);
  return registry;
}
