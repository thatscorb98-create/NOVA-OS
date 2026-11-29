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
  web_search: {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the live web through the owner\'s configured provider. Use it for anything that changes: competitors, prices, news, a company, a person, a product. Returns titles, URLs and snippets. Cite the URLs you actually received, and if it fails say why instead of guessing.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to search for, in plain words.' },
          limit: {
            type: 'number',
            description: 'How many results to return, 1 to 10. Defaults to 5.',
          },
        },
        required: ['query'],
      },
    },
  },
  list_files: {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List the files the owner attached to this conversation, with their size. Call this before read_file when you are unsure of an exact file name.',
      parameters: { type: 'object', properties: {} },
    },
  },
  read_file: {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read an attached text file by its exact name. Returns up to 8000 characters per call; pass an offset to continue where the last read stopped.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'The exact file name, from list_files or the attachment list.',
          },
          offset: {
            type: 'number',
            description: 'Character offset to start from. Defaults to the beginning.',
          },
        },
        required: ['name'],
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
