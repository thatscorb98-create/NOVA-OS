import type { Tool } from './types.ts';

/**
 * Phase 0, step 2: the first six tools, each over something that already
 * exists. Nothing here is a stub.
 *
 *   web_search   → providers/search.ts
 *   fetch_page   → providers/website.ts
 *   save_note    → company_memory (same write as the memory.remember job)
 *   create_job   → the enqueue_agent_job RPC, restricted to safe kinds
 *   draft_email  → queues echo.draft_email (never sends)
 *   send_email   → queues relay.send_email, which re-checks every send gate
 *
 * The registry wraps these with schema validation, the approval gate and the
 * output cap. These tool bodies only describe and delegate.
 */

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface PageEvidence {
  url: string;
  finalUrl: string;
  httpStatus: number;
  title: string;
  description: string;
  text: string;
  emails: string[];
  hasHttps: boolean;
  wordCount: number;
}

export type PageOutcome =
  | { ok: true; evidence: PageEvidence }
  | { ok: false; reason: string; httpStatus: number };

/** The two shapes of the Supabase client this module needs. */
export interface AdminLike {
  from(table: string): {
    insert(row: Record<string, unknown>): {
      select(columns: string): PromiseLike<{
        data: unknown;
        error: { code?: string; message: string } | null;
      }>;
    };
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export interface CoreDeps {
  admin: AdminLike;
  search(query: string, limit: number): Promise<SearchHit[]>;
  fetchPage(url: string): Promise<PageOutcome>;
}

const MEMORY_SCOPES = ['company', 'agent', 'project', 'customer'] as const;
const MEMORY_KINDS = ['fact', 'preference', 'decision', 'summary', 'note'] as const;

/**
 * Kinds the model may queue itself. Sends, payment links, payment records and
 * deliveries are excluded on purpose: those are exactly the actions the repo's
 * standing rule says a model never triggers on its own, and they have their own
 * handlers with their own gates.
 */
export const QUEUEABLE_KINDS = [
  'atlas.discover',
  'atlas.research',
  'sterling.score',
  'sterling.analyze',
  'echo.draft_email',
  'echo.draft_follow_up',
  'closer.draft_reply',
  'closer.check_inbox',
  'sentinel.verify_lead',
  'sentinel.qa',
  'forge.produce',
  'memory.remember',
  'audit.run',
  'rehearsal.run',
  'nova.orchestrate',
  'relay.plan_retention',
  'ai.probe',
  'system.ping',
  'system.health_sweep',
] as const;

/** Never queueable through create_job: these move money or leave the building. */
export const BLOCKED_KINDS = [
  'relay.send_email',
  'relay.auto_send',
  'relay.send_checkout',
  'relay.create_payment_intent',
  'relay.record_payment',
  'relay.send_delivery',
] as const;

const MAX_PAGE_TEXT = 6000;

function stableHash(text: string): string {
  // FNV-1a, 32-bit. Only needs to be stable within one run's inputs.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function enqueue(
  deps: CoreDeps,
  ownerId: string,
  kind: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  priority: number,
): Promise<{ ok: true; output: unknown } | { ok: false; output: null; error: string }> {
  const { data, error } = await deps.admin.rpc('enqueue_agent_job', {
    p_kind: kind,
    p_payload: payload,
    p_idempotency_key: idempotencyKey,
    p_priority: priority,
    p_owner_id: ownerId,
  });

  if (error) return { ok: false, output: null, error: `could not queue ${kind}: ${error.message}` };

  const row = (Array.isArray(data) ? data[0] : data) as { id?: string } | null;
  return { ok: true, output: { kind, jobId: row?.id ?? null, idempotencyKey } };
}

export function createCoreTools(deps: CoreDeps): Tool[] {
  return [
    {
      name: 'web_search',
      description:
        'Search the live web through the owner\'s configured provider. Use it for anything that changes: a company, a person, prices, competitors, news. Returns titles, URLs and snippets — cite only URLs you actually received. Fails, rather than guessing, when no provider is configured.',
      risk: 'read',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', minLength: 3, maxLength: 300, description: 'What to search for, in plain words.' },
          limit: { type: 'integer', minimum: 1, maximum: 10, description: 'How many results. Defaults to 5.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      run: async (input) => {
        const query = String(input.query).trim();
        const limit = typeof input.limit === 'number' ? input.limit : 5;
        try {
          const hits = await deps.search(query, limit);
          return {
            ok: true,
            output: {
              query,
              count: hits.length,
              results: hits.slice(0, limit).map((hit) => ({
                title: hit.title,
                url: hit.url,
                snippet: hit.snippet,
              })),
            },
          };
        } catch (error) {
          return { ok: false, output: null, error: messageOf(error) };
        }
      },
    },

    {
      name: 'fetch_page',
      description:
        'Read one public web page as clean text, with its title, description and any email addresses found. Use it to check a business\'s own site before writing about it. Respects robots.txt and refuses private or invalid URLs; a failure returns the reason and the HTTP status instead of a page.',
      risk: 'read',
      idempotent: true,
      maxOutputChars: 7000,
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 8, maxLength: 2048, description: 'The full http(s) URL to read.' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      run: async (input) => {
        const url = String(input.url).trim();
        try {
          const page = await deps.fetchPage(url);
          if (!page.ok) {
            return { ok: false, output: null, error: `${page.reason} (HTTP ${page.httpStatus})` };
          }

          const evidence = page.evidence;
          return {
            ok: true,
            output: {
              url: evidence.url,
              finalUrl: evidence.finalUrl,
              httpStatus: evidence.httpStatus,
              title: evidence.title,
              description: evidence.description,
              wordCount: evidence.wordCount,
              hasHttps: evidence.hasHttps,
              emails: evidence.emails,
              text: evidence.text.slice(0, MAX_PAGE_TEXT),
              textTruncated: evidence.text.length > MAX_PAGE_TEXT,
            },
          };
        } catch (error) {
          return { ok: false, output: null, error: messageOf(error) };
        }
      },
    },

    {
      name: 'save_note',
      description:
        'Save one durable company fact, preference or decision so later runs can recall it. Keep it self-contained and under 1200 characters. Returns whether it was stored or already present; repeating the same note never creates a duplicate.',
      risk: 'write',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          note: { type: 'string', minLength: 3, maxLength: 1200, description: 'The fact to remember.' },
          scope: { type: 'string', enum: MEMORY_SCOPES, description: 'Defaults to company.' },
          kind: { type: 'string', enum: MEMORY_KINDS, description: 'Defaults to note.' },
          projectId: { type: 'string', maxLength: 64, description: 'Required when scope is project.' },
          tags: {
            type: 'array',
            items: { type: 'string', maxLength: 40 },
            maxItems: 8,
            description: 'Optional keywords for recall.',
          },
        },
        required: ['note'],
        additionalProperties: false,
      },
      run: async (input, ctx) => {
        const scope = typeof input.scope === 'string' ? input.scope : 'company';
        if (scope === 'project' && typeof input.projectId !== 'string') {
          return { ok: false, output: null, error: 'a project-scoped note needs projectId' };
        }

        const tags = Array.isArray(input.tags) ? input.tags.filter((tag) => typeof tag === 'string').slice(0, 8) : [];

        const { data, error } = await deps.admin
          .from('company_memory')
          .insert({
            owner_id: ctx.ownerId,
            scope,
            kind: typeof input.kind === 'string' ? input.kind : 'note',
            source: 'agent',
            project_id: scope === 'project' ? input.projectId : null,
            text: String(input.note).trim(),
            tags,
            pinned: false,
          })
          .select('id');

        // 23505 = the dedupe index already holds this text. That is success.
        if (error && error.code !== '23505') {
          return { ok: false, output: null, error: `could not write memory: ${error.message}` };
        }

        const rows = Array.isArray(data) ? data : [];
        return { ok: true, output: { saved: rows.length > 0, deduplicated: Boolean(error) || rows.length === 0 } };
      },
    },

    {
      name: 'create_job',
      description:
        'Queue one internal job for the worker and return its job id. Use it to start work that takes longer than one step: research, scoring, drafting, QA, discovery. It cannot queue sends, payment links, payment records or deliveries — those have their own approved paths. Repeating the same call with the same payload reuses the same idempotency key.',
      risk: 'write',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: QUEUEABLE_KINDS, description: 'The job kind to queue.' },
          payload: { type: 'object', description: 'Arguments for that job kind.' },
          idempotencyKey: { type: 'string', minLength: 3, maxLength: 200, description: 'Optional; derived from the payload when omitted.' },
          priority: { type: 'integer', minimum: 0, maximum: 200, description: 'Defaults to 100.' },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      run: async (input, ctx) => {
        const kind = String(input.kind);
        const payload = isRecord(input.payload) ? input.payload : {};
        const key = typeof input.idempotencyKey === 'string'
          ? input.idempotencyKey
          : `tool:${ctx.ownerId}:${kind}:${stableHash(JSON.stringify(payload))}`;
        const priority = typeof input.priority === 'number' ? input.priority : 100;

        return enqueue(deps, ctx.ownerId, kind, payload, key, priority);
      },
    },

    {
      name: 'draft_email',
      description:
        'Queue a first-touch email draft for one lead. It writes a draft only and never sends: the draft still has to pass the send gates and an owner approval. Returns the job id and the idempotency key, so retrying the same lead does not draft twice. Costs one model call when the worker picks it up.',
      risk: 'spend',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          leadId: { type: 'string', minLength: 8, maxLength: 64, description: 'The lead to draft for.' },
        },
        required: ['leadId'],
        additionalProperties: false,
      },
      run: async (input, ctx) => {
        const leadId = String(input.leadId);
        return enqueue(
          deps,
          ctx.ownerId,
          'echo.draft_email',
          { leadId, agentId: 'echo' },
          `tool:draft:${leadId}`,
          95,
        );
      },
    },

    {
      name: 'send_email',
      description:
        'Queue the send of one already-approved draft. It never composes and never bypasses a gate: the worker re-reads the email switch, the company mode, suppression, the daily and weekly caps and the compliance footer, and refuses if any of them is closed. Returns the job id; a refused send is reported by the job, not hidden.',
      risk: 'external_send',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          messageId: { type: 'string', minLength: 8, maxLength: 64, description: 'The approved draft to send.' },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
      run: async (input, ctx) => {
        const messageId = String(input.messageId);
        return enqueue(
          deps,
          ctx.ownerId,
          'relay.send_email',
          { messageId },
          `tool:send:${messageId}`,
          70,
        );
      },
    },
  ];
}
