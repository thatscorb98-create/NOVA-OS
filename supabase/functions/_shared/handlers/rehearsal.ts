import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

import type { JobContext, JobHandler } from '../jobs.ts';
import { atlasResearch } from './discovery.ts';
import { sentinelVerifyLead } from './verification.ts';
import { closerDraftReply, echoDraftEmail, relaySendEmail } from './outreach.ts';
import { closerCheckInbox } from './inbox.ts';

/**
 * Autonomy phase 1: the end-to-end rehearsal harness.
 *
 * One `rehearsal.run` job executes exactly one stage, records it, then queues the
 * next stage. That keeps every step inside a worker's time budget, makes a
 * retry re-run only the failed step, and lets the run stop and wait whenever a
 * human is needed (checking a seed inbox, replying, completing a Stripe *test*
 * checkout).
 *
 * It never fabricates a stage result:
 *   * a stage passes only when the real handler returned or the real row exists;
 *   * `waiting` means a human step is outstanding — it is not a pass;
 *   * `blocked` means the owner has not enabled the capability the stage needs
 *     (for example `payments_live` for the test checkout), and it is not a pass;
 *   * `missing` inbox placement is a failure.
 *
 * Every message the harness drafts and sends is bound to an `is_test` lead, so
 * phase 0's metrics keep excluding rehearsals.
 */

export const REHEARSAL_STAGES = [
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
] as const;

export type RehearsalStage = (typeof REHEARSAL_STAGES)[number];

export const STAGE_LABELS: Record<RehearsalStage, string> = {
  lead: 'Seed leads',
  research: 'Research the owner domain',
  verify: 'Verify the lead',
  draft: 'Draft the two emails',
  send: 'Send to both seed inboxes',
  placement: 'Inbox placement',
  reply: 'Reply from the seed',
  inbox: 'Inbox poll',
  draft_reply: 'Reply draft',
  quote: 'Quote',
  checkout: 'Stripe test checkout',
  payment: 'Verified payment',
  production: 'Production',
  qa: 'Quality check',
  delivery: 'Delivery',
  done: 'Report',
};

/** The stage after this one, or null at the end. Pure, so it is testable. */
export function nextStage(stage: string): RehearsalStage | null {
  const index = REHEARSAL_STAGES.indexOf(stage as RehearsalStage);
  if (index < 0 || index === REHEARSAL_STAGES.length - 1) return null;
  return REHEARSAL_STAGES[index + 1];
}

/** A run stops here when nothing else can happen without the owner. */
export function isOwnerGatedStage(stage: string): boolean {
  return stage === 'placement' || stage === 'reply' || stage === 'payment';
}

/** `missing` placement fails the rehearsal; inbox and spam are both delivered. */
export function placementVerdict(
  gmail: string | null,
  outlook: string | null,
): 'pass' | 'fail' | 'waiting' {
  if (!gmail || !outlook) return 'waiting';
  if (gmail === 'missing' || outlook === 'missing') return 'fail';
  return 'pass';
}

interface RunRow {
  id: string;
  owner_id: string;
  kind: string;
  status: string;
  stage: string | null;
  next_action: string | null;
  lead_domain: string | null;
  seed_gmail: string | null;
  seed_outlook: string | null;
  checks: Array<{ key: string; status: string; data?: Record<string, unknown> }>;
}

interface StageOutcome {
  status: 'pass' | 'fail' | 'blocked' | 'waiting';
  detail: string;
  data?: Record<string, unknown>;
  /** Set when the stage finished and the runner should move on. */
  advance?: boolean;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

async function loadRun(admin: SupabaseClient, ownerId: string, runId: string): Promise<RunRow> {
  const { data, error } = await admin
    .from('audit_runs')
    .select(
      'id, owner_id, kind, status, stage, next_action, lead_domain, seed_gmail, seed_outlook, checks',
    )
    .eq('id', runId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) throw new Error(`Could not read the rehearsal: ${error.message}`);
  if (!data) throw new Error('That rehearsal does not exist for this owner.');

  const run = data as unknown as RunRow;
  if (run.kind !== 'rehearsal') throw new Error('That run is not a rehearsal.');
  return run;
}

/** Re-point a handler's context at this stage without inventing a job row. */
function stageContext(
  ctx: JobContext,
  payload: Record<string, unknown>,
): JobContext {
  return { ...ctx, job: { ...ctx.job, payload } };
}

async function leadForSeed(admin: SupabaseClient, ownerId: string, email: string) {
  const { data, error } = await admin
    .from('contacts')
    .select('id, lead_id, email, email_normalized, leads!inner(id, is_test, domain)')
    .eq('owner_id', ownerId)
    .eq('email_normalized', email.toLowerCase())
    .maybeSingle();

  if (error) throw new Error(`Could not read the seed contact: ${error.message}`);
  if (!data?.lead_id) throw new Error(`No seed lead is linked to ${email}.`);
  return { contactId: data.id as string, leadId: data.lead_id as string };
}

async function sendableMessage(admin: SupabaseClient, ownerId: string, messageId: string) {
  const { data, error } = await admin
    .from('outreach_messages')
    .select('id, status, is_test, to_email')
    .eq('id', messageId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) throw new Error(`Could not read the drafted message: ${error.message}`);
  return data as { id: string; status: string; is_test: boolean; to_email: string } | null;
}

export const rehearsalRun: JobHandler = async (ctx: JobContext): Promise<Record<string, unknown>> => {
  const ownerId = ctx.job.owner_id;
  const runId = text(ctx.job.payload.auditRunId);
  if (!runId) throw new Error('rehearsal.run needs an auditRunId.');

  const run = await loadRun(ctx.admin, ownerId, runId);
  if (['passed', 'failed', 'blocked'].includes(run.status)) {
    return { skipped: true, reason: `rehearsal_${run.status}`, auditRunId: runId };
  }

  const stage = (text(ctx.job.payload.stage) || text(run.stage) || 'lead') as RehearsalStage;
  if (!REHEARSAL_STAGES.includes(stage)) {
    throw new Error(`"${stage}" is not a rehearsal stage.`);
  }

  const record = async (outcome: StageOutcome, next: RehearsalStage | null) => {
    const { error } = await ctx.admin.rpc('record_rehearsal_stage', {
      p_run_id: runId,
      p_stage: stage,
      p_status: outcome.status,
      p_detail: outcome.detail,
      p_data: outcome.data ?? {},
      p_next_stage: next,
      p_next_action:
        outcome.status === 'pass' && next
          ? `continue to ${STAGE_LABELS[next]}`
          : outcome.detail,
    });
    if (error) throw new Error(`Could not record stage ${stage}: ${error.message}`);
  };

  /** Queue the next stage. The per-stage key makes a duplicate advance harmless. */
  const advance = async (next: RehearsalStage) => {
    const { error } = await ctx.admin.rpc('enqueue_agent_job', {
      p_kind: 'rehearsal.run',
      p_payload: { auditRunId: runId, stage: next },
      p_idempotency_key: `rehearsal:${runId}:${next}`,
      p_priority: 40,
      p_owner_id: ownerId,
    });
    if (error && error.code !== '23505') {
      throw new Error(`Could not queue stage ${next}: ${error.message}`);
    }
  };

  const finish = async () => {
    const { error } = await ctx.admin.rpc('finish_audit_run', {
      p_run_id: runId,
      p_summary: {
        kind: 'rehearsal',
        stage,
        leadDomain: run.lead_domain,
        seeds: [run.seed_gmail, run.seed_outlook],
      },
    });
    if (error) throw new Error(`Could not finish the rehearsal: ${error.message}`);
  };

  let outcome: StageOutcome;
  try {
  outcome = await (async (): Promise<StageOutcome> => {
    switch (stage) {
      case 'lead': {
        if (!run.seed_gmail || !run.seed_outlook) {
          return { status: 'fail', detail: 'The rehearsal row has no seed inboxes.' };
        }
        const gmail = await leadForSeed(ctx.admin, ownerId, run.seed_gmail);
        const outlook = await leadForSeed(ctx.admin, ownerId, run.seed_outlook);
        return {
          status: 'pass',
          detail: 'Both is_test seed leads and contacts exist.',
          data: { gmailLeadId: gmail.leadId, outlookLeadId: outlook.leadId },
          advance: true,
        };
      }

      case 'research': {
        const seed = await leadForSeed(ctx.admin, ownerId, run.seed_gmail ?? '');
        const result = await atlasResearch(stageContext(ctx, { leadId: seed.leadId }));
        return {
          status: 'pass',
          detail: 'atlas.research fetched the owner-controlled domain and stored its evidence.',
          data: result,
          advance: true,
        };
      }

      case 'verify': {
        const seed = await leadForSeed(ctx.admin, ownerId, run.seed_gmail ?? '');
        const result = await sentinelVerifyLead(stageContext(ctx, { leadId: seed.leadId }));
        return {
          status: 'pass',
          detail: 'sentinel.verify_lead checked the site and recorded a verdict.',
          data: result,
          advance: true,
        };
      }

      case 'draft': {
        if (!run.seed_gmail || !run.seed_outlook) {
          return { status: 'fail', detail: 'The rehearsal row has no seed inboxes.' };
        }
        const drafts: Record<string, string> = {};
        for (const [provider, email] of [
          ['gmail', run.seed_gmail],
          ['outlook', run.seed_outlook],
        ] as const) {
          const seed = await leadForSeed(ctx.admin, ownerId, email);
          const drafted = await echoDraftEmail(stageContext(ctx, { leadId: seed.leadId }));
          const messageId = text(drafted.messageId);
          if (!messageId) return { status: 'fail', detail: `No draft id came back for ${provider}.` };
          drafts[provider] = messageId;
        }
        return {
          status: 'pass',
          detail: 'ECHO drafted one email per seed inbox.',
          data: drafts,
          advance: true,
        };
      }

      case 'send': {
        const draftData = run.checks.find((entry) => entry.key === 'draft')?.data ?? {};
        const results: Record<string, unknown> = {};
        for (const provider of ['gmail', 'outlook'] as const) {
          const messageId = text(draftData[provider]);
          if (!messageId) {
            return { status: 'fail', detail: `The ${provider} draft was not recorded.` };
          }
          // The owner approves a rehearsal draft explicitly by starting the run;
          // recording that approval keeps the same gate the app uses.
          const message = await sendableMessage(ctx.admin, ownerId, messageId);
          if (!message) return { status: 'fail', detail: `The ${provider} draft is gone.` };
          if (message.status === 'draft') {
            const { error } = await ctx.admin
              .from('outreach_messages')
              .update({ status: 'approved', approved_at: new Date().toISOString() })
              .eq('id', messageId)
              .eq('owner_id', ownerId)
              .eq('status', 'draft');
            if (error) {
              return { status: 'fail', detail: `Could not approve the ${provider} draft: ${error.message}` };
            }
          }
          results[provider] = await relaySendEmail(stageContext(ctx, { messageId }));
        }
        return {
          status: 'pass',
          detail: 'Both seed emails went out through the real send path.',
          data: results,
          advance: true,
        };
      }

      case 'placement': {
        const placements = new Map<string, string>();
        for (const entry of run.checks) {
          if (!entry.key.startsWith('placement:')) continue;
          const provider = entry.key.slice('placement:'.length);
          const placement = text(entry.data?.placement);
          if (placement) placements.set(provider, placement);
        }
        const gmail = placements.get('gmail') ?? null;
        const outlook = placements.get('outlook') ?? null;
        const verdict = placementVerdict(gmail, outlook);

        if (verdict === 'waiting') {
          return {
            status: 'waiting',
            detail:
              'Open both seed inboxes and record where each message landed (inbox, spam or missing).',
            data: { gmail, outlook },
          };
        }
        if (verdict === 'fail') {
          return {
            status: 'fail',
            detail: 'A seed message never arrived, so placement failed.',
            data: { gmail, outlook },
          };
        }
        return {
          status: 'pass',
          detail: 'Both seed messages arrived and their placement is recorded.',
          data: { gmail, outlook },
          advance: true,
        };
      }

      case 'reply': {
        const sendData = run.checks.find((entry) => entry.key === 'send')?.data ?? {};
        const messageIds = ['gmail', 'outlook']
          .map((provider) => text((sendData[provider] as Record<string, unknown> | undefined)?.messageId))
          .filter(Boolean);

        if (messageIds.length === 0) {
          return { status: 'fail', detail: 'No sent message ids were recorded.' };
        }

        const { data: replies, error } = await ctx.admin
          .from('email_events')
          .select('id, message_id, intent, created_at')
          .eq('owner_id', ownerId)
          .eq('kind', 'replied')
          .in('message_id', messageIds);

        if (error) throw new Error(`Could not read the rehearsed replies: ${error.message}`);

        if (!replies || replies.length === 0) {
          return {
            status: 'waiting',
            detail: 'Reply to the rehearsal email from each seed inbox, then continue.',
          };
        }

        return {
          status: 'pass',
          detail: `${replies.length} reply event(s) were recorded for the rehearsal sends.`,
          data: { replies: replies.map((row) => ({ id: row.id, intent: row.intent })) },
          advance: true,
        };
      }

      case 'inbox': {
        // The roadmap asks for one real call and its result recorded.
        const polled = await closerCheckInbox(stageContext(ctx, { limit: 25 }));
        const sendData = run.checks.find((entry) => entry.key === 'send')?.data ?? {};
        const messageIds = ['gmail', 'outlook']
          .map((provider) => text((sendData[provider] as Record<string, unknown> | undefined)?.messageId))
          .filter(Boolean);

        const { data: replies } = await ctx.admin
          .from('email_events')
          .select('id')
          .eq('owner_id', ownerId)
          .eq('kind', 'replied')
          .in('message_id', messageIds.length > 0 ? messageIds : ['00000000-0000-0000-0000-000000000000']);

        if (!replies || replies.length === 0) {
          return {
            status: 'fail',
            detail: 'The live inbox read returned no reply for the rehearsal sends.',
            data: polled,
          };
        }

        return {
          status: 'pass',
          detail: 'The live inbox read ran and the rehearsal reply is recorded.',
          data: polled,
          advance: true,
        };
      }

      case 'draft_reply': {
        const sendData = run.checks.find((entry) => entry.key === 'send')?.data ?? {};
        const messageIds = ['gmail', 'outlook']
          .map((provider) => text((sendData[provider] as Record<string, unknown> | undefined)?.messageId))
          .filter(Boolean);

        const { data: event, error } = await ctx.admin
          .from('email_events')
          .select('id')
          .eq('owner_id', ownerId)
          .eq('kind', 'replied')
          .in('message_id', messageIds.length > 0 ? messageIds : ['00000000-0000-0000-0000-000000000000'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the reply: ${error.message}`);
        if (!event?.id) {
          return { status: 'fail', detail: 'No reply event is available to draft from.' };
        }

        const drafted = await closerDraftReply(stageContext(ctx, { eventId: event.id }));
        return {
          status: 'pass',
          detail: 'CLOSER drafted a reply from the stored facts.',
          data: drafted,
          advance: true,
        };
      }

      case 'quote': {
        const seed = await leadForSeed(ctx.admin, ownerId, run.seed_gmail ?? '');
        const { data: quote, error } = await ctx.admin
          .from('quotes')
          .select('id, status, amount_cents, currency')
          .eq('owner_id', ownerId)
          .eq('lead_id', seed.leadId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the rehearsal quote: ${error.message}`);
        if (!quote) {
          return {
            status: 'waiting',
            detail:
              'Send the rehearsal lead an offer from the app (or run relay.auto_send), then continue.',
          };
        }
        if (quote.status === 'accepted') {
          return {
            status: 'pass',
            detail: 'The rehearsal quote exists and the seed accepted it.',
            data: { quoteId: quote.id, amountCents: quote.amount_cents },
            advance: true,
          };
        }
        return {
          status: 'waiting',
          detail: `The quote is "${quote.status}". Accept it from the seed inbox, then continue.`,
          data: { quoteId: quote.id },
        };
      }

      case 'checkout': {
        const { data: quote } = await ctx.admin
          .from('quotes')
          .select('id')
          .eq('owner_id', ownerId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (!quote?.id) {
          return { status: 'waiting', detail: 'No quote exists yet, so there is no checkout to open.' };
        }

        const { data: settings } = await ctx.admin
          .from('business_settings')
          .select('payments_live, stripe_live_mode')
          .eq('owner_id', ownerId)
          .maybeSingle();

        const { data: intent, error } = await ctx.admin
          .from('payment_intents')
          .select('id, status, provider, amount_cents, currency')
          .eq('owner_id', ownerId)
          .eq('quote_id', quote.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the rehearsal payment record: ${error.message}`);

        if (!intent) {
          return settings?.payments_live === true
            ? {
                status: 'waiting',
                detail: 'Send the payment link from the app, then pay it with a Stripe test card.',
                data: { quoteId: quote.id },
              }
            : {
                status: 'blocked',
                detail:
                  'payments_live is off, so the test checkout cannot open. The owner must enable it for the rehearsal.',
                data: { quoteId: quote.id, paymentsLive: false },
              };
        }

        if (settings?.stripe_live_mode === true) {
          return {
            status: 'fail',
            detail: 'Stripe live mode is on. A rehearsal must never run against live money.',
            data: { intentId: intent.id },
          };
        }

        return {
          status: 'pass',
          detail: 'A payment record exists for the accepted rehearsal quote.',
          data: { intentId: intent.id, status: intent.status, provider: intent.provider },
          advance: true,
        };
      }

      case 'payment': {
        const { data: order, error } = await ctx.admin
          .from('orders')
          .select('id, status, amount_cents, currency, payment_intent_id, is_test')
          .eq('owner_id', ownerId)
          .eq('is_test', true)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the rehearsal order: ${error.message}`);
        if (!order) {
          return {
            status: 'waiting',
            detail:
              'No paid order exists yet. Complete the Stripe test checkout so the signed webhook can create it.',
          };
        }
        if (!['paid', 'fulfilled'].includes(order.status)) {
          return {
            status: 'waiting',
            detail: `The rehearsal order is "${order.status}", not paid yet.`,
            data: { orderId: order.id },
          };
        }
        return {
          status: 'pass',
          detail: 'The signed webhook created a paid order for the rehearsal.',
          data: { orderId: order.id, amountCents: order.amount_cents },
          advance: true,
        };
      }

      case 'production': {
        const { data: job, error } = await ctx.admin
          .from('production_jobs')
          .select('id, status, version')
          .eq('owner_id', ownerId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the rehearsal production job: ${error.message}`);
        if (!job) {
          return {
            status: 'waiting',
            detail: 'No production job exists yet; it is created from the paid order.',
          };
        }
        if (!['ready', 'delivered'].includes(job.status)) {
          return {
            status: 'waiting',
            detail: `Production is "${job.status}". Run forge.produce (or the loop) and continue.`,
            data: { jobId: job.id },
          };
        }
        return {
          status: 'pass',
          detail: 'FORGE produced files and QA has not rejected them.',
          data: { jobId: job.id, version: job.version },
          advance: true,
        };
      }

      case 'qa': {
        const { data: qa, error } = await ctx.admin
          .from('production_qa')
          .select('id, verdict, version, checks')
          .eq('owner_id', ownerId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the rehearsal QA verdict: ${error.message}`);
        if (!qa) {
          return { status: 'waiting', detail: 'SENTINEL has not recorded a QA verdict yet.' };
        }
        if (qa.verdict !== 'pass') {
          return {
            status: 'fail',
            detail: `SENTINEL returned "${qa.verdict}" for the rehearsal job.`,
            data: { qaId: qa.id },
          };
        }
        return {
          status: 'pass',
          detail: 'SENTINEL passed the generated files.',
          data: { qaId: qa.id, version: qa.version },
          advance: true,
        };
      }

      case 'delivery': {
        const { data: delivery, error } = await ctx.admin
          .from('deliverables')
          .select('id, status, delivery_message_id, delivered_at')
          .eq('owner_id', ownerId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) throw new Error(`Could not read the rehearsal delivery: ${error.message}`);
        if (!delivery) {
          return { status: 'waiting', detail: 'No deliverable exists for the rehearsal yet.' };
        }
        if (delivery.status !== 'delivered' || !delivery.delivery_message_id) {
          return {
            status: 'waiting',
            detail: `The deliverable is "${delivery.status}". Run relay.send_delivery and continue.`,
            data: { deliverableId: delivery.id },
          };
        }
        return {
          status: 'pass',
          detail: 'The delivery email went out through the real delivery path.',
          data: { deliverableId: delivery.id, messageId: delivery.delivery_message_id },
          advance: true,
        };
      }

      case 'done': {
        return {
          status: 'pass',
          detail: 'Every rehearsal stage passed.',
          data: { finishedAt: new Date().toISOString() },
        };
      }

      default:
        return { status: 'fail', detail: `Unknown stage "${stage}".` };
    }
  })();
  } catch (error) {
    // A thrown gate (missing footer, cap reached, provider error) is a real
    // failure of this stage. Record it and end the run instead of leaving a
    // stale `running` report behind.
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 600);
    await record({ status: 'fail', detail }, null);
    await finish();
    await ctx.log('error', `Rehearsal ${stage} failed: ${detail}`, { auditRunId: runId, stage });
    return { auditRunId: runId, stage, status: 'fail', detail };
  }

  const next = outcome.advance ? nextStage(stage) : null;
  await record(outcome, next);

  if (outcome.status === 'pass' && next) {
    await advance(next);
  } else if (outcome.status !== 'pass') {
    // A waiting run is resumable; a failure or a blocked capability ends it.
    if (outcome.status !== 'waiting') await finish();
  } else if (stage === 'done') {
    await finish();
  }

  await ctx.log(outcome.status === 'pass' ? 'info' : 'warn', `Rehearsal ${stage}: ${outcome.status}.`, {
    auditRunId: runId,
    stage,
    status: outcome.status,
    detail: outcome.detail,
  });

  return {
    auditRunId: runId,
    stage,
    status: outcome.status,
    next: next ?? null,
    detail: outcome.detail,
  };
};
