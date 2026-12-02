import type { JobContext, JobHandler, JobRow } from '../jobs.ts';
import type { JsonSchema, Risk, Tool, ToolContext, ToolResult } from './types.ts';

/**
 * Phase 0: the 25 cloud job handlers, behind the registry.
 *
 * `core.ts` wraps six capabilities chosen for the model. This file wraps the
 * things the worker already knows how to do — the 25 kinds in `HANDLERS` — so
 * "every old capability is invocable through the registry" is a fact rather
 * than a claim, and every such call is written to `tool_calls` by the registry.
 *
 * Three kinds already have a dedicated core tool under a shorter name
 * (`memory.remember` → `save_note`, `echo.draft_email` → `draft_email`,
 * `relay.send_email` → `send_email`). They are listed here with `coveredBy`
 * instead of being registered twice, so the model is never shown two tools for
 * one capability. Every kind is still reachable, and a test checks that.
 *
 * The handler map is injected rather than imported: `jobs.ts` pulls in the
 * providers, the model gateway and the Stripe client, and this module must stay
 * testable offline. `wiring.ts` passes the real `HANDLERS`.
 */

export interface HandlerToolDeps {
  admin: JobContext['admin'];
  handlers: Record<string, JobHandler>;
}

export interface HandlerToolSpec {
  /** The job kind, exactly as `HANDLERS` spells it. */
  kind: string;
  risk: Risk;
  idempotent: boolean;
  /** Approval-only even though the risk class is `write`. */
  requiresApproval?: boolean;
  description: string;
  inputSchema: JsonSchema;
  /** The core tool that already exposes this capability, if there is one. */
  coveredBy?: 'save_note' | 'draft_email' | 'send_email';
}

/** `atlas.discover` → `atlas_discover`; the registry only allows snake_case. */
export function handlerToolName(kind: string): string {
  return kind.replace(/\./g, '_');
}

const LEAD_ID: JsonSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 64,
  description: 'The lead id, as returned by discovery or the leads table.',
};

const MESSAGE_ID: JsonSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 64,
  description: 'The outreach message id of an existing draft.',
};

const QUOTE_ID: JsonSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 64,
  description: 'The quote id of an existing quote.',
};

const JOB_ID: JsonSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 64,
  description: 'The production job id.',
};

const AUDIT_RUN_ID: JsonSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 64,
  description: 'The audit or rehearsal run id.',
};

const NO_ARGUMENTS: JsonSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

export const HANDLER_TOOL_SPECS: readonly HandlerToolSpec[] = [
  {
    kind: 'system.ping',
    risk: 'read',
    idempotent: false,
    description:
      'Liveness check for the job queue: returns pong, the current time and the attempt number. It changes no company state; use it only to prove the queue path works.',
    inputSchema: NO_ARGUMENTS,
  },
  {
    kind: 'system.health_sweep',
    risk: 'write',
    idempotent: false,
    description:
      'Requeue jobs whose worker lock expired so a crashed worker cannot strand them. Takes no arguments and writes only recovery state; a sweep with nothing stale reports zero requeued.',
    inputSchema: NO_ARGUMENTS,
  },
  {
    kind: 'atlas.discover',
    risk: 'write',
    idempotent: false,
    description:
      'Search the configured provider for new leads and store them for this owner. Optional query and limit (1-20); without a query it uses the owner\'s saved discovery brief. It creates lead rows, so a second search can add new leads rather than repeat the first.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 3, maxLength: 300, description: 'What to look for, in plain words.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'How many leads to store. Defaults to 10.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'atlas.research',
    risk: 'write',
    idempotent: true,
    description:
      'Read one lead\'s own website and store the page evidence and extracted facts. Needs leadId; snippet and sourceUrl are optional hints from discovery. Returns what was stored, or why the page could not be read. The lead\'s idempotency key makes a repeat harmless.',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: LEAD_ID,
        snippet: { type: 'string', maxLength: 500, description: 'The discovery snippet, as a research hint.' },
        sourceUrl: { type: 'string', maxLength: 2048, description: 'The URL discovery found the lead on.' },
      },
      required: ['leadId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'sterling.score',
    risk: 'write',
    idempotent: false,
    description:
      'Score one lead deterministically from the facts already stored and write the score. Needs leadId. No model call and no money; with unchanged facts the same input produces the same score.',
    inputSchema: {
      type: 'object',
      properties: { leadId: LEAD_ID },
      required: ['leadId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'sterling.analyze',
    risk: 'spend',
    idempotent: false,
    description:
      'Ask the model to pick one service from the owner\'s catalogue for a lead and explain why. Needs leadId. Costs one metered model call, so it needs an owner approval for this exact call; a refused or unavailable gateway is reported, not hidden.',
    inputSchema: {
      type: 'object',
      properties: { leadId: LEAD_ID },
      required: ['leadId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'echo.draft_email',
    risk: 'spend',
    idempotent: true,
    description: 'Already exposed as the core tool `draft_email`; not registered a second time.',
    inputSchema: { type: 'object', properties: {} },
    coveredBy: 'draft_email',
  },
  {
    kind: 'echo.draft_follow_up',
    risk: 'spend',
    idempotent: true,
    description:
      'Draft a follow-up email for one existing follow-up record. Needs followUpId; it writes a draft and never sends. Costs one metered model call, so it needs an owner approval for this exact call.',
    inputSchema: {
      type: 'object',
      properties: {
        followUpId: {
          type: 'string',
          minLength: 8,
          maxLength: 64,
          description: 'The follow-up row to draft for.',
        },
      },
      required: ['followUpId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'closer.draft_reply',
    risk: 'spend',
    idempotent: true,
    description:
      'Draft a reply to one inbound message event. Needs the numeric eventId; it writes a draft and never sends. Costs one metered model call, so it needs an owner approval for this exact call. The event id is the idempotency key.',
    inputSchema: {
      type: 'object',
      properties: {
        eventId: {
          type: 'integer',
          minimum: 1,
          description: 'The inbound message event to reply to.',
        },
      },
      required: ['eventId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'closer.check_inbox',
    risk: 'write',
    idempotent: false,
    description:
      'Poll the owner\'s connected inbox and attach matching replies to their threads. Optional limit (1-100, default 25). It reads the mail provider and writes matches; a poll that sees the same reply twice can attach it twice.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many recent messages to read.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'relay.send_email',
    risk: 'external_send',
    idempotent: false,
    description: 'Already exposed as the core tool `send_email`; not registered a second time.',
    inputSchema: { type: 'object', properties: {} },
    coveredBy: 'send_email',
  },
  {
    kind: 'relay.auto_send',
    risk: 'external_send',
    idempotent: true,
    description:
      'Send one approved message through the auto-send path, which re-reads the email switch, the company mode, suppression and the daily and weekly caps. Needs messageId and an owner approval for this exact call; the message id is the idempotency key, and a refused send is reported rather than hidden.',
    inputSchema: {
      type: 'object',
      properties: { messageId: MESSAGE_ID },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'relay.send_checkout',
    risk: 'external_send',
    idempotent: false,
    description:
      'Create a Stripe Checkout Session for an accepted quote and email the link. Needs quoteId and an owner approval for this exact call. It leaves the building and touches money state, and refuses when payments are not live or the quote is not accepted.',
    inputSchema: {
      type: 'object',
      properties: { quoteId: QUOTE_ID },
      required: ['quoteId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'relay.create_payment_intent',
    risk: 'write',
    idempotent: false,
    // Not a spend and not an external send, but money state is never recorded on
    // the model's own decision.
    requiresApproval: true,
    description:
      'Record the amount owed for an accepted quote so it can be collected later. Needs quoteId and an owner approval for this exact call. It refuses a quote that is not accepted and never charges anything itself.',
    inputSchema: {
      type: 'object',
      properties: { quoteId: QUOTE_ID },
      required: ['quoteId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'relay.record_payment',
    risk: 'write',
    idempotent: false,
    // Same reason as create_payment_intent: recording money state is a decision
    // the owner makes, not one the model makes.
    requiresApproval: true,
    description:
      'Record a provider-reported payment status against one payment intent. Needs intentId, a status of pending, succeeded, failed or cancelled, and an owner approval for this exact call; a succeeded status also needs the provider reference, so a payment that never happened cannot be stored as one.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: {
          type: 'string',
          minLength: 8,
          maxLength: 64,
          description: 'The payment intent row to update.',
        },
        status: {
          type: 'string',
          enum: ['pending', 'succeeded', 'failed', 'cancelled'],
          description: 'The status the provider reported.',
        },
        providerRef: {
          type: 'string',
          maxLength: 200,
          description: 'The provider reference; required when status is succeeded.',
        },
      },
      required: ['intentId', 'status'],
      additionalProperties: false,
    },
  },
  {
    kind: 'forge.produce',
    risk: 'write',
    idempotent: true,
    description:
      'Generate the deliverable files for one production job and move it to QA. Needs jobId; it refuses when production is switched off or the job is already ready, delivered or cancelled. The job and version key make a repeat harmless.',
    inputSchema: {
      type: 'object',
      properties: { jobId: JOB_ID },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'sentinel.verify_lead',
    risk: 'write',
    idempotent: true,
    description:
      'Verify one lead\'s freshness and contact details and write the verification. Needs leadId, with optional snippet and sourceUrl hints. The lead and UTC day form the idempotency key, so the same day\'s repeat reuses the first verification.',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: LEAD_ID,
        snippet: { type: 'string', maxLength: 500, description: 'The claim or snippet being checked.' },
        sourceUrl: { type: 'string', maxLength: 2048, description: 'Where the snippet was seen.' },
      },
      required: ['leadId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'sentinel.qa',
    risk: 'write',
    idempotent: true,
    description:
      'Quality-check the files produced for one production job at one version. Needs jobId and an optional version (defaults to the job\'s current one). It writes the QA result and queues the next step; the job and version key make a repeat harmless.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: JOB_ID,
        version: { type: 'integer', minimum: 1, description: 'The produced version to check.' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'relay.send_delivery',
    risk: 'external_send',
    idempotent: false,
    description:
      'Send the delivery links for one deliverable to the customer. Needs deliverableId and an owner approval for this exact call; it leaves the building and re-checks that the deliverable belongs to this owner and is ready.',
    inputSchema: {
      type: 'object',
      properties: {
        deliverableId: {
          type: 'string',
          minLength: 8,
          maxLength: 64,
          description: 'The deliverable to send.',
        },
      },
      required: ['deliverableId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'nova.orchestrate',
    risk: 'write',
    idempotent: false,
    description:
      'Run one company cycle: read the owner\'s snapshot and queue at most one next action. Optional cycleKey (defaults to this call\'s id). It writes queue and cycle state, never a message or a payment.',
    inputSchema: {
      type: 'object',
      properties: {
        cycleKey: {
          type: 'string',
          minLength: 3,
          maxLength: 120,
          description: 'A stable key for this cycle, so a retry does not start a second one.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'relay.plan_retention',
    risk: 'spend',
    idempotent: false,
    description:
      'Draft the post-sale retention messages (receipt, review request, recurring offer) for one delivered message. Needs messageId. It drafts only and never sends, but costs model calls, so it needs an owner approval for this exact call.',
    inputSchema: {
      type: 'object',
      properties: { messageId: MESSAGE_ID },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'audit.run',
    risk: 'read',
    idempotent: false,
    description:
      'Run the read-only dry-run audit for one audit run. Needs auditRunId; it refuses a run that is not a dry run and writes only audit check rows.',
    inputSchema: {
      type: 'object',
      properties: { auditRunId: AUDIT_RUN_ID },
      required: ['auditRunId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'rehearsal.run',
    risk: 'write',
    idempotent: false,
    description:
      'Advance one stage of the owner-started end-to-end rehearsal. Needs auditRunId and an optional stage. Every message it touches is bound to an is_test lead, and it writes test rows only.',
    inputSchema: {
      type: 'object',
      properties: {
        auditRunId: AUDIT_RUN_ID,
        stage: {
          type: 'string',
          enum: [
            'lead',
            'research',
            'verify',
            'draft',
            'send',
            'placement',
            'reply',
            'inbox',
            'draft_reply',
            'quote',
            'checkout',
            'payment',
            'production',
            'qa',
            'delivery',
            'done',
          ],
          description: 'The stage to run; defaults to the run\'s current stage.',
        },
      },
      required: ['auditRunId'],
      additionalProperties: false,
    },
  },
  {
    kind: 'ai.probe',
    risk: 'spend',
    idempotent: true,
    description:
      'Prove the model gateway works with the smallest possible metered call. Optional text sample (up to 4000 characters). It spends money, so it needs an owner approval for this exact call; one probe per run reuses the first ledger entry.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 4000, description: 'A sample to summarise; defaults to a fixed one.' },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'memory.remember',
    risk: 'write',
    idempotent: true,
    description: 'Already exposed as the core tool `save_note`; not registered a second time.',
    inputSchema: { type: 'object', properties: {} },
    coveredBy: 'save_note',
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A handler expects the row it was queued from. A direct registry call has no
 * `agent_jobs` row, so the run's id stands in: handlers that key idempotency on
 * the job id then key on the run, which is the same unit of work. Without a run
 * the owner is used, so two probes by one owner can never be charged twice.
 */
function jobContextFor(
  spec: HandlerToolSpec,
  input: Record<string, unknown>,
  ctx: ToolContext,
  deps: HandlerToolDeps,
): JobContext {
  const job: JobRow = {
    id: ctx.runId && ctx.runId.length > 0 ? ctx.runId : `direct:${ctx.ownerId}`,
    owner_id: ctx.ownerId,
    kind: spec.kind,
    payload: { ...input },
    attempts: 0,
    max_attempts: 1,
    checkpoint: {},
  };

  return {
    job,
    admin: deps.admin,
    log: async (level, message, data) => {
      await ctx.log?.(level, `[${spec.kind}] ${message}`, data);
    },
    checkpoint: async () => {
      // There is no queued job behind a direct call, so a checkpoint has
      // nowhere honest to land. Dropping it beats writing to a job id this call
      // does not own.
    },
  };
}

function handlerTool(spec: HandlerToolSpec, deps: HandlerToolDeps): Tool {
  return {
    name: handlerToolName(spec.kind),
    description: spec.description,
    inputSchema: spec.inputSchema,
    risk: spec.risk,
    idempotent: spec.idempotent,
    requiresApproval: spec.requiresApproval === true,
    run: async (input, ctx): Promise<ToolResult> => {
      const handler = deps.handlers[spec.kind];
      if (typeof handler !== 'function') {
        return {
          ok: false,
          output: null,
          error: `the ${spec.kind} handler is not installed in this build`,
        };
      }

      try {
        const output = await handler(jobContextFor(spec, input, ctx, deps));

        // A handler may report failure in its result instead of throwing
        // (ai.probe does). The run log must show that as a failed call.
        if (isRecord(output) && output.ok === false) {
          const reason = typeof output.reason === 'string' ? output.reason : 'failed without a reason';
          const detail = typeof output.detail === 'string' ? `: ${output.detail}` : '';
          return { ok: false, output: null, error: `${spec.kind} reported ${reason}${detail}` };
        }

        return { ok: true, output };
      } catch (error) {
        return { ok: false, output: null, error: messageOf(error) };
      }
    },
  };
}

/**
 * Every handler kind the model can reach, minus the three the core tools
 * already expose. 22 tools for 25 kinds; all 25 are reachable through one
 * registry built from this and `createCoreTools()`.
 */
export function createHandlerTools(deps: HandlerToolDeps): Tool[] {
  return HANDLER_TOOL_SPECS.filter((spec) => spec.coveredBy === undefined).map((spec) =>
    handlerTool(spec, deps)
  );
}
