/**
 * Phase 0 acceptance: one real run, written to the live database.
 *
 *   deno run -A scripts/phase0-live-run.ts
 *
 * This is not the Phase 1 loop — that does not exist yet. It is the smallest
 * harness that produces the evidence criterion (b) asks for: a `runs` row, its
 * `steps`, and one `tool_calls` row per call, all written by the same code the
 * worker will use (`createToolRegistry`, `createCoreTools`,
 * `createHandlerTools`, `toolCallLogger`). Nothing here re-implements the log
 * shape; the only thing this file supplies is the transport — a SQL client —
 * because the harness runs outside Supabase's edge runtime and holds no
 * service-role key.
 *
 * What the run does, and why each call is here:
 *   fetch_page                  a real read of a public page
 *   save_note                   a real write to company_memory
 *   relay_create_payment_intent refused: money state is approval-only
 *   relay_record_payment        refused: money state is approval-only
 *   send_email                  refused: external_send is approval-only
 *
 * No model is called, so the run costs nothing. The handler map is empty on
 * purpose: a money-state tool that got as far as running would fail with
 * "handler is not installed", which distinguishes a working gate from a broken
 * one. The script exits non-zero unless every expectation above is met, so a
 * green workflow means the evidence exists rather than that nothing crashed.
 */

import { Client } from 'jsr:@db/postgres@0';
import { createCoreTools, type AdminLike } from '../supabase/functions/_shared/tools/core.ts';
import { createHandlerTools } from '../supabase/functions/_shared/tools/handler-tools.ts';
import type { JobContext } from '../supabase/functions/_shared/jobs.ts';
import { toolCallLogger, type ToolCallWriter } from '../supabase/functions/_shared/tools/logging.ts';
import { createToolRegistry } from '../supabase/functions/_shared/tools/registry.ts';
import { fetchPageEvidence } from '../supabase/functions/_shared/providers/website.ts';
import type { ToolContext, ToolResult } from '../supabase/functions/_shared/tools/types.ts';

const GOAL = 'Phase 0 acceptance: every registry call writes one tool_calls row';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): string | undefined {
  const fields = (error as { fields?: { code?: string } })?.fields;
  return fields?.code;
}

const url = Deno.env.get('PHASE0_DB_URL');
if (!url) throw new Error('PHASE0_DB_URL is not set');

const parsed = new URL(url);
const fromUrl = parsed.password === '' || parsed.password === '[YOUR-PASSWORD]'
  ? ''
  : decodeURIComponent(parsed.password);
const password = fromUrl || Deno.env.get('PHASE0_DB_PASSWORD') || '';
if (!password) throw new Error('no database password in PHASE0_DB_URL or PHASE0_DB_PASSWORD');

const sql = new Client({
  hostname: parsed.hostname,
  port: Number(parsed.port || 5432),
  user: decodeURIComponent(parsed.username),
  password,
  database: parsed.pathname.replace(/^\//, '') || 'postgres',
  tls: { enabled: true },
});
await sql.connect();

/** The one writer `save_note` needs, over SQL instead of PostgREST. */
const admin: AdminLike = {
  from(table) {
    return {
      insert(row) {
        return {
          select() {
            return (async () => {
              if (table !== 'company_memory') {
                return { data: null, error: { message: `the harness has no writer for ${table}` } };
              }
              try {
                const result = await sql.queryObject`
                  insert into public.company_memory
                    (owner_id, scope, kind, source, project_id, text, tags, pinned)
                  values (
                    ${row.owner_id}, ${row.scope}, ${row.kind}, ${row.source},
                    ${row.project_id}, ${row.text}, ${row.tags}, ${row.pinned}
                  )
                  returning id
                `;
                return { data: (result.rows as { id: string }[]).map((entry) => ({ id: entry.id })), error: null };
              } catch (error) {
                return { data: null, error: { code: codeOf(error), message: messageOf(error) } };
              }
            })();
          },
        };
      },
    };
  },
  rpc() {
    return Promise.resolve({ data: null, error: { message: 'the harness does not call rpc' } });
  },
};

/** The production sink, pointed at the live `tool_calls` table. */
const writer: ToolCallWriter = {
  from(table) {
    if (table !== 'tool_calls') throw new Error(`toolCallLogger only writes tool_calls, not ${table}`);
    return {
      insert(row) {
        return (async () => {
          try {
            await sql.queryObject`
              insert into public.tool_calls
                (run_id, owner_id, tool, risk, ok, duration_ms, input, output)
              values (
                ${row.run_id}, ${row.owner_id}, ${row.tool}, ${row.risk}, ${row.ok}, ${row.duration_ms},
                ${row.input === null ? null : JSON.stringify(row.input)}::jsonb,
                ${row.output === null ? null : JSON.stringify(row.output)}::jsonb
              )
            `;
            return { error: null };
          } catch (error) {
            return { error: { message: messageOf(error) } };
          }
        })();
      },
    };
  },
};

async function ownerId(): Promise<string> {
  const settings = await sql.queryObject`select owner_id from public.business_settings limit 1`;
  const first = (settings.rows[0] as { owner_id?: unknown } | undefined)?.owner_id;
  if (typeof first === 'string') return first;

  const users = await sql.queryObject`select id from auth.users order by created_at limit 1`;
  const id = (users.rows[0] as { id?: unknown } | undefined)?.id;
  if (typeof id !== 'string') throw new Error('the project has no owner to attribute a run to');
  return id;
}

interface CallExpectation {
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
  /** Text the error must contain when `ok` is false. */
  expects?: string;
}

const CALLS: CallExpectation[] = [
  { tool: 'fetch_page', input: { url: 'https://example.com/' }, ok: true },
  {
    tool: 'save_note',
    input: { note: 'Phase 0 acceptance run: the registry writes one tool_calls row per call.', scope: 'company' },
    ok: true,
  },
  {
    tool: 'relay_create_payment_intent',
    input: { quoteId: 'phase0-acceptance-quote' },
    ok: false,
    expects: 'approval required',
  },
  {
    tool: 'relay_record_payment',
    input: { intentId: 'phase0-acceptance-intent', status: 'pending' },
    ok: false,
    expects: 'approval required',
  },
  { tool: 'send_email', input: { messageId: 'phase0-acceptance-message' }, ok: false, expects: 'approval required' },
];

const registry = createToolRegistry([
  ...createCoreTools({
    admin,
    search: async () => {
      throw new Error('the harness does not call a search provider');
    },
    fetchPage: fetchPageEvidence,
  }),
  // No handlers: a refusal must come from the approval gate, not from a fake.
  // The handler map is empty, so the stricter client type is never used.
  ...createHandlerTools({ admin: admin as unknown as JobContext['admin'], handlers: {} }),
]);

const owner = await ownerId();

const runRows = await sql.queryObject`
  insert into public.runs (owner_id, goal, status)
  values (${owner}, ${GOAL}, 'running')
  returning id, created_at
`;
const runId = String((runRows.rows[0] as { id: string }).id);

const logged: string[] = [];
const ctx: ToolContext = {
  ownerId: owner,
  runId,
  recordToolCall: toolCallLogger(writer),
  log: (level, message) => {
    logged.push(`${level}: ${message}`);
  },
};

const results: { tool: string; input: Record<string, unknown>; result: ToolResult }[] = [];
for (const call of CALLS) {
  results.push({ tool: call.tool, input: call.input, result: await registry.run(call.tool, call.input, ctx) });
}

// Steps: the ordered log a reader of the run sees. One per call, then a note.
for (const [index, entry] of results.entries()) {
  await sql.queryObject`
    insert into public.steps (owner_id, run_id, idx, kind, content)
    values (
      ${owner}, ${runId}, ${index}, 'tool',
      ${JSON.stringify({ tool: entry.tool, ok: entry.result.ok, error: entry.result.error ?? null })}::jsonb
    )
  `;
}

await sql.queryObject`
  insert into public.steps (owner_id, run_id, idx, kind, content)
  values (
    ${owner}, ${runId}, ${results.length}, 'note',
    ${JSON.stringify({
      note: 'Harness run: no model was called and no money moved. Three calls were refused by the approval gate on purpose.',
      calls: results.length,
    })}::jsonb
  )
`;

await sql.queryObject`
  update public.runs
     set status = 'done', finished_at = now(), cost_usd = 0
   where id = ${runId} and owner_id = ${owner}
`;

// Read back exactly what a person would see in Supabase.
const run = (await sql.queryObject`select * from public.runs where id = ${runId}`).rows[0] as {
  status: string;
  cost_usd: number | string;
};
const steps = (
  await sql.queryObject`select idx, kind, content, created_at from public.steps where run_id = ${runId} order by idx`
).rows as { idx: number; kind: string }[];
const toolCalls = (
  await sql.queryObject`
    select tool, risk, ok, duration_ms, input, output, created_at
      from public.tool_calls
     where run_id = ${runId}
     order by created_at, tool
  `
).rows as { tool: string; risk: string | null; ok: boolean; duration_ms: number }[];

const evidence = {
  generatedAt: new Date().toISOString(),
  database: parsed.hostname,
  run,
  steps,
  toolCalls,
};

await Deno.writeTextFile(
  new URL('../docs/phase0-run-evidence.json', import.meta.url),
  `${JSON.stringify(evidence, null, 2)}\n`,
);

// Prove the evidence rather than assuming it.
const problems: string[] = [];
if (toolCalls.length !== CALLS.length) {
  problems.push(`expected ${CALLS.length} tool_calls rows, found ${toolCalls.length}`);
}
if (steps.length !== CALLS.length + 1) {
  problems.push(`expected ${CALLS.length + 1} steps, found ${steps.length}`);
}
for (const [index, expectation] of CALLS.entries()) {
  const actual = results[index].result;
  if (actual.ok !== expectation.ok) {
    problems.push(`${expectation.tool}: expected ok=${expectation.ok}, got ok=${actual.ok} (${actual.error ?? ''})`);
  }
  if (expectation.expects && !(actual.error ?? '').includes(expectation.expects)) {
    problems.push(`${expectation.tool}: expected a refusal naming "${expectation.expects}", got "${actual.error ?? ''}"`);
  }
}
if (run.status !== 'done') problems.push(`the run is "${run.status}", not done`);
if (problems.length > 0) {
  console.error(`The acceptance run did not produce the expected evidence:\n- ${problems.join('\n- ')}`);
  await sql.end();
  Deno.exit(1);
}

console.log(
  JSON.stringify(
    {
      runId,
      owner,
      status: run.status,
      costUsd: run.cost_usd,
      steps: steps.length,
      toolCalls: toolCalls.map((row) => ({ tool: row.tool, risk: row.risk, ok: row.ok })),
    },
    null,
    2,
  ),
);
await sql.end();
