import type { ModelToolDefinition } from '@/lib/model/client';
import type { AgentToolId } from '@/types/nova';

/**
 * Tool schemas exposed to the model. Every tool is executed locally against the
 * real workspace; results are persisted. Nothing is simulated.
 */

const DEFINITIONS: Partial<Record<AgentToolId, ModelToolDefinition>> = {
  list_workspace: {
    type: 'function',
    function: {
      name: 'list_workspace',
      description:
        'Read the current local workspace: projects and your most relevant saved memories. Use before assuming what exists.',
      parameters: { type: 'object', properties: {} },
    },
  },
  save_memory: {
    type: 'function',
    function: {
      name: 'save_memory',
      description:
        'Save a durable fact, preference or decision so it can be recalled in future conversations. Keep it under 300 characters and self-contained.',
      parameters: {
        type: 'object',
        properties: {
          note: { type: 'string', description: 'The fact to remember.' },
          scope: {
            type: 'string',
            enum: ['agent', 'global', 'project'],
            description:
              'agent = private to you, global = shared by every agent, project = tied to one project.',
          },
          project_id: {
            type: 'string',
            description: 'Required when scope is project. Use an id from list_workspace.',
          },
          kind: {
            type: 'string',
            enum: ['fact', 'preference', 'decision', 'note'],
            description: 'What kind of memory this is.',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional keywords that make this easier to recall.',
          },
        },
        required: ['note'],
      },
    },
  },
  recall_memory: {
    type: 'function',
    function: {
      name: 'recall_memory',
      description:
        'Search your persistent memory and past conversations for anything relevant to a topic. Use when the owner refers to earlier work, preferences or projects.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'What to look for, e.g. "pricing decision" or "launch audience".',
          },
          scope: {
            type: 'string',
            enum: ['all', 'global', 'project', 'agent', 'conversation'],
            description: 'Optional scope filter. Defaults to all memories you can access.',
          },
        },
        required: ['query'],
      },
    },
  },
};

export function toolDefinitionsFor(ids: AgentToolId[]): ModelToolDefinition[] {
  return ids
    .map((id) => DEFINITIONS[id])
    .filter((definition): definition is ModelToolDefinition => Boolean(definition));
}
