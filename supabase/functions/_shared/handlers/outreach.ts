import {
  appendComplianceFooter,
  deliverabilityBlockedReason,
  sendBlockedReason,
  type DeliverabilityState,
  unsubscribeHeaders,
} from '../compliance.ts';
import {
  composeDraft,
  copySchema,
  COPY_INSTRUCTION,
  type CopyFact,
} from '../copy.ts';
import { shortHash } from '../facts.ts';
import type { JobContext, JobHandler } from '../jobs.ts';
import { llmConfigFromEnv, structuredCall, supabaseLedger } from '../llm.ts';
import { OUTREACH_MODES } from '../loop-policy.ts';
import { emailProviderStatus, ProviderNotConfigured, sendEmail } from '../providers/agentmail.ts';
import { quoteLinkUrl, signQuoteToken } from '../quote-link.ts';

/**
 * Phase 3 handlers.
 *
 *   echo.draft_email → one draft per lead: the template, or (phase 5) two
 *                     model sentences that pass the copy guard, each citing
 *                     this lead's facts. No model writes a price or a name.
 *   relay.send_email → send an approved draft, if and only if every gate holds
 *
 * Both fail closed. A disabled toggle, a paused company, a suppressed address, a
 * missing provider key or a reached cap produces an explicit error and a stored
 * reason — never a message that claims to have been delivered.
 */

interface SettingsRow {
  autonomy_mode: string;
  email_enabled: boolean;
  daily_email_cap: number;
  company_name: string;
  auto_send_outreach: boolean;
  /** Phase 0 compliance footer. Empty values block every cold email. */
  sender_name: string | null;
  postal_address: string | null;
  reply_to: string | null;
  /** Phase 0 geography: cold email stays inside these areas (US when empty). */
  geography: string[] | null;
}

interface LeadRow {
  id: string;
  business_name: string;
  website: string | null;
  location: string | null;
  status: string;
  score: number | null;
  score_breakdown: Record<string, unknown> | null;
  recommended_service_key: string | null;
  recommended_service: string | null;
  is_test: boolean | null;
}

interface ContactRow {
  id: string;
  name: string | null;
  email: string;
  email_normalized: string | null;
  opted_out: boolean;
}

interface FollowUpRow {
  id: string;
  message_id: string;
  lead_id: string | null;
  contact_id: string | null;
  kind: string;
  status: string;
  due_at: string;
  note: string | null;
}

async function loadSettings(ctx: JobContext): Promise<SettingsRow> {
  const { data, error } = await ctx.admin
    .from('business_settings')
    .select(
      'autonomy_mode, email_enabled, daily_email_cap, company_name, auto_send_outreach, sender_name, postal_address, reply_to, geography',
    )
    .eq('owner_id', ctx.job.owner_id)
    .maybeSingle();

  if (error) throw new Error(`Could not read business settings: ${error.message}`);
  if (!data) throw new Error('No business settings exist for this owner yet.');

  return data as SettingsRow;
}

/**
 * Hand a freshly written draft to the auto-send step when the owner armed it.
 *
 * This only queues the draft. `relay.auto_send` re-reads the switch and every
 * send gate before it approves or sends anything, so turning the switch off
 * between the two jobs still stops the mail.
 */
async function chainAutoSend(
  ctx: JobContext,
  settings: SettingsRow,
  messageId: string,
): Promise<void> {
  if (!settings.auto_send_outreach) return;
  if (!settings.email_enabled) return;
  if (!OUTREACH_MODES.has(settings.autonomy_mode)) return;

  const { error } = await ctx.admin.rpc('enqueue_agent_job', {
    p_kind: 'relay.auto_send',
    p_payload: { messageId },
    p_idempotency_key: `auto:${messageId}`,
    p_priority: 72,
    p_owner_id: ctx.job.owner_id,
  });

  if (error) {
    await ctx.log(
      'warn',
      `The draft was written but could not be queued for auto-send: ${error.message}`,
      { messageId },
    );
  }
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

interface PreparedOffer {
  quoteId: string;
  url: string;
  serviceName: string;
  amountCents: number;
  deliveryDays: number;
}

/**
 * Put the offer in writing for a lead that replied with interest.
 *
 * The amount comes from the owner's catalog, never from the reply text and never
 * from a model. If the recommended service has no price, no quote is written and
 * the reply says so instead of inventing a figure.
 */
async function prepareOffer(
  ctx: JobContext,
  ownerId: string,
  leadId: string,
  businessName: string,
): Promise<{ offer: PreparedOffer | null; reason: string | null }> {
  const { data: lead, error: leadError } = await ctx.admin
    .from('leads')
    .select('id, business_name, recommended_service_key')
    .eq('id', leadId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (leadError) throw new Error(`Could not load the lead for the offer: ${leadError.message}`);
  if (!lead) return { offer: null, reason: 'the lead no longer exists' };

  const serviceKey = (lead.recommended_service_key as string | null) ?? null;
  if (!serviceKey) {
    return { offer: null, reason: 'no priced service is recommended for this lead' };
  }

  const { data: service, error: serviceError } = await ctx.admin
    .from('service_catalog')
    .select('key, name, description, price_cents, delivery_days, enabled')
    .eq('owner_id', ownerId)
    .eq('key', serviceKey)
    .maybeSingle();

  if (serviceError) throw new Error(`Could not read the catalog: ${serviceError.message}`);
  if (!service?.enabled) return { offer: null, reason: 'the recommended service is not enabled' };

  const price = service.price_cents as number | null;
  if (price === null || price <= 0) {
    return {
      offer: null,
      reason: `${service.name as string} has no fixed price, so no figure was written`,
    };
  }

  const deliveryDays = Math.max(1, Math.min(90, Number(service.delivery_days ?? 7)));
  const expiresAt = new Date(Date.now() + 14 * 86_400_000);

  // Reuse an open offer for this lead instead of creating a second one.
  const { data: openQuote } = await ctx.admin
    .from('quotes')
    .select('id, title, amount_cents, delivery_days, expires_at')
    .eq('owner_id', ownerId)
    .eq('lead_id', leadId)
    .in('status', ['sent', 'accepted'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const reusable =
    openQuote && (!openQuote.expires_at || Date.parse(String(openQuote.expires_at)) > Date.now())
      ? openQuote
      : null;

  let quoteId = (reusable?.id as string | undefined) ?? '';
  const amountCents = Number(reusable?.amount_cents ?? price);
  const days = Number(reusable?.delivery_days ?? deliveryDays);
  const title = String(
    reusable?.title ?? `${service.name as string} for ${businessName || 'your business'}`,
  ).slice(0, 160);

  if (!quoteId) {
    const { data: created, error: insertError } = await ctx.admin
      .from('quotes')
      .insert({
        owner_id: ownerId,
        lead_id: leadId,
        service_key: serviceKey,
        title,
        scope: String(service.description ?? '').slice(0, 2000),
        deliverables: '',
        terms: '',
        amount_cents: amountCents,
        currency: 'usd',
        delivery_days: days,
        expires_at: expiresAt.toISOString(),
        status: 'sent',
        sent_at: new Date().toISOString(),
      })
      .select('id')
      .single();

    if (insertError || !created?.id) {
      return {
        offer: null,
        reason: `the offer could not be stored: ${insertError?.message ?? 'no row returned'}`,
      };
    }
    quoteId = created.id as string;
  }

  const linkExpiry = reusable?.expires_at ? new Date(String(reusable.expires_at)) : expiresAt;
  const token = await signQuoteToken(quoteId, linkExpiry);

  return {
    offer: {
      quoteId,
      url: quoteLinkUrl(token),
      serviceName: service.name as string,
      amountCents,
      deliveryDays: days,
    },
    reason: null,
  };
}

function reasonsFrom(breakdown: Record<string, unknown> | null): string[] {
  if (!breakdown) return [];
  const raw = (breakdown as { reasons?: unknown }).reasons;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
}

export const echoDraftEmail: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const settings = await loadSettings(ctx);

  if (settings.autonomy_mode === 'paused') {
    throw new Error('The company is paused, so no draft was written.');
  }

  const leadId = typeof ctx.job.payload.leadId === 'string' ? ctx.job.payload.leadId : '';
  if (!leadId) throw new Error('echo.draft_email needs a leadId.');

  const { data: lead, error: leadError } = await ctx.admin
    .from('leads')
    .select(
      'id, business_name, website, location, status, score, score_breakdown, recommended_service_key, recommended_service, is_test',
    )
    .eq('id', leadId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (leadError) throw new Error(`Could not load the lead: ${leadError.message}`);
  if (!lead) throw new Error('That lead no longer exists for this owner.');

  const row = lead as LeadRow;
  if (row.status !== 'qualified' && row.status !== 'researched') {
    throw new Error(`Lead status is "${row.status}"; only a researched or qualified lead can be drafted for.`);
  }

  // Prefer the contact explicitly asked for, otherwise the first real address.
  const requestedContactId =
    typeof ctx.job.payload.contactId === 'string' ? ctx.job.payload.contactId : null;

  let contactQuery = ctx.admin
    .from('contacts')
    .select('id, name, email, email_normalized, opted_out')
    .eq('owner_id', ownerId)
    .eq('lead_id', leadId)
    .eq('opted_out', false)
    .order('created_at', { ascending: true })
    .limit(1);

  if (requestedContactId) {
    contactQuery = ctx.admin
      .from('contacts')
      .select('id, name, email, email_normalized, opted_out')
      .eq('owner_id', ownerId)
      .eq('lead_id', leadId)
      .eq('id', requestedContactId)
      .limit(1);
  }

  const { data: contacts, error: contactError } = await contactQuery;
  if (contactError) throw new Error(`Could not load contacts: ${contactError.message}`);

  const contact = (contacts ?? [])[0] as ContactRow | undefined;
  if (!contact) {
    throw new Error('This lead has no public contact address yet, so there is nobody to write to.');
  }

  const normalized = (contact.email_normalized ?? contact.email).toLowerCase().trim();

  const { data: suppressed, error: suppressionError } = await ctx.admin.rpc('is_email_suppressed', {
    p_owner: ownerId,
    p_email: normalized,
  });
  if (suppressionError) throw new Error(`Could not check suppression: ${suppressionError.message}`);
  if (suppressed === true) {
    throw new Error('That address is on the suppression list, so no draft was written.');
  }

  const { data: blockedDeal } = await ctx.admin
    .from('deals')
    .select('stage')
    .eq('owner_id', ownerId)
    .eq('lead_id', leadId)
    .maybeSingle();

  if (blockedDeal?.stage === 'do_not_contact') {
    throw new Error('That lead is marked do not contact, so no draft was written.');
  }

  const { data: openMessages, error: openError } = await ctx.admin
    .from('outreach_messages')
    .select('id, status')
    .eq('owner_id', ownerId)
    .eq('lead_id', leadId)
    .in('status', ['draft', 'approved', 'sending'])
    .limit(1);

  if (openError) throw new Error(`Could not check open messages: ${openError.message}`);
  if ((openMessages ?? []).length > 0) {
    return { skipped: true, reason: 'open_message_exists' };
  }

  let priceCents: number | null = null;
  let deliveryDays = 7;
  let serviceName = row.recommended_service;

  if (row.recommended_service_key) {
    const { data: service } = await ctx.admin
      .from('service_catalog')
      .select('name, price_cents, delivery_days, enabled')
      .eq('owner_id', ownerId)
      .eq('key', row.recommended_service_key)
      .maybeSingle();

    if (service) {
      serviceName = (service.name as string) ?? serviceName;
      deliveryDays = (service.delivery_days as number) ?? 7;
      priceCents = (service.price_cents as number | null) ?? null;
    }
  }

  const draftFacts = {
    businessName: row.business_name,
    contactName: contact.name,
    companyName: settings.company_name,
    serviceName,
    priceCents,
    deliveryDays,
    observed: reasonsFrom(row.score_breakdown),
    website: row.website,
  };

  // Phase 5: the arm is a hash of the lead id, so the follow-up and the
  // Scoreboard report agree on it and both arms see comparable leads.
  const variantResponse = await ctx.admin.rpc('outreach_variant', { p_lead_id: leadId });
  const variant = variantResponse.data === 'llm' ? 'llm' : 'template';

  const { data: factRows } = await ctx.admin
    .from('lead_facts')
    .select('id, kind, value')
    .eq('owner_id', ownerId)
    .eq('lead_id', leadId)
    .order('fetched_at', { ascending: true })
    .limit(20);

  const facts = (factRows ?? []) as CopyFact[];

  let candidate: unknown = null;
  let copyNote: string | null = variant === 'template' ? 'template arm of the copy test' : null;
  let cents = 0;

  if (variant === 'llm') {
    const aiState = await ctx.admin
      .from('business_settings')
      .select('ai_enabled')
      .eq('owner_id', ownerId)
      .maybeSingle();

    if (aiState.data?.ai_enabled !== true) {
      copyNote = 'the AI gateway is switched off';
    } else if (facts.length === 0) {
      // Nothing to cite means nothing the guard could check; the template arm
      // is the honest fallback rather than an opener with no evidence.
      copyNote = 'no facts were stored for this lead';
    } else {
      const outcome = await structuredCall({
        ledger: supabaseLedger(ctx.admin),
        config: llmConfigFromEnv(),
        ownerId,
        jobId: ctx.job.id,
        purpose: 'outreach_copy',
        idempotencyKey: `copy:${leadId}:${shortHash(
          facts.map((fact) => `${fact.id}:${fact.value}`).join('|'),
        )}`,
        instruction: COPY_INSTRUCTION,
        data: {
          business: {
            name: row.business_name,
            website: row.website,
            location: row.location,
          },
          facts: facts.map((fact) => ({ id: fact.id, kind: fact.kind, value: fact.value })),
          service: serviceName
            ? { name: serviceName, delivery_days: deliveryDays }
            : null,
        },
        schema: copySchema(facts.map((fact) => fact.id)),
        inputFactIds: facts.map((fact) => fact.id),
      });

      if (!outcome.ok) {
        copyNote = `the model call did not produce a usable answer (${outcome.reason})`;
      } else {
        candidate = outcome.value;
        cents = outcome.cents;
      }
    }
  }

  const composed = composeDraft({ facts, draft: draftFacts }, candidate);

  const { data: inserted, error: insertError } = await ctx.admin
    .from('outreach_messages')
    .insert({
      owner_id: ownerId,
      lead_id: leadId,
      contact_id: contact.id,
      to_email: normalized,
      to_name: contact.name,
      subject: composed.subject,
      body: composed.body,
      status: 'draft',
      idempotency_key: `draft:${leadId}:${contact.id}`,
      is_test: Boolean(row.is_test),
      variant: composed.variant,
      citations: composed.citations,
      fallback_reason: copyNote ?? composed.reason,
    })
    .select('id, subject')
    .single();

  if (insertError) {
    if (insertError.code === '23505') return { skipped: true, reason: 'draft_exists' };
    throw new Error(`Could not store the draft: ${insertError.message}`);
  }

  await chainAutoSend(ctx, settings, inserted.id);

  await ctx.log('info', `Draft prepared for ${row.business_name} (not sent).`, {
    leadId,
    messageId: inserted.id,
    variant: composed.variant,
    fallbackReason: copyNote ?? composed.reason,
    citations: composed.citations,
    cents,
    autoQueued: settings.auto_send_outreach,
  });

  return {
    messageId: inserted.id,
    subject: inserted.subject,
    variant: composed.variant,
    status: 'draft',
    sent: false,
  };
};

export const echoDraftFollowUp: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const followUpId =
    typeof ctx.job.payload.followUpId === 'string' ? ctx.job.payload.followUpId : '';
  if (!followUpId) throw new Error('echo.draft_follow_up needs a followUpId.');

  const { data: followUpData, error: followUpError } = await ctx.admin
    .from('follow_ups')
    .select('id, message_id, lead_id, contact_id, kind, status, due_at, note')
    .eq('id', followUpId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (followUpError) throw new Error(`Could not load the follow-up: ${followUpError.message}`);
  const followUp = followUpData as FollowUpRow | null;
  if (!followUp) throw new Error('That follow-up no longer exists for this owner.');
  if (followUp.status !== 'scheduled') return { skipped: true, reason: followUp.status };

  if (Date.parse(followUp.due_at) > Date.now()) {
    throw new Error('This follow-up is not due yet.');
  }

  const { data: originalData, error: originalError } = await ctx.admin
    .from('outreach_messages')
    .select('id, status, to_email, to_name, subject, lead_id, is_test, variant')
    .eq('id', followUp.message_id)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (originalError) throw new Error(`Could not load the original message: ${originalError.message}`);
  const original = originalData as {
    id: string;
    status: string;
    to_email: string;
    to_name: string | null;
    subject: string;
    lead_id: string | null;
    is_test: boolean | null;
    variant: string | null;
  } | null;

  if (!original) throw new Error('The original message no longer exists.');
  if (original.status !== 'sent') {
    throw new Error(`The original message is "${original.status}", so no follow-up is written.`);
  }

  const { data: negative } = await ctx.admin
    .from('email_events')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('message_id', original.id)
    .eq('kind', 'replied')
    .in('intent', ['stop', 'not_interested', 'complaint'])
    .limit(1)
    .maybeSingle();

  if (negative) {
    throw new Error('They replied negatively, so no follow-up is written.');
  }

  // Phase 5 cap: at most two follow-ups per thread, whatever their kind.
  const { count: followUpDrafts } = await ctx.admin
    .from('outreach_messages')
    .select('id', { count: 'exact', head: true })
    .eq('owner_id', ownerId)
    .eq('to_email', original.to_email)
    .like('idempotency_key', 'followup:%');

  if ((followUpDrafts ?? 0) >= 2) {
    return { skipped: true, reason: 'follow_up_cap' };
  }

  const { data: suppressed, error: suppressionError } = await ctx.admin.rpc('is_email_suppressed', {
    p_owner: ownerId,
    p_email: original.to_email,
  });
  if (suppressionError) throw new Error(`Could not check suppression: ${suppressionError.message}`);
  if (suppressed === true) {
    throw new Error('That address is suppressed, so no follow-up is written.');
  }

  const settings = await loadSettings(ctx);
  if (settings.autonomy_mode === 'paused') {
    throw new Error('The company is paused, so no follow-up draft was written.');
  }

  // A contact or lead preference can change between scheduling and drafting.
  const { data: optedOut } = await ctx.admin
    .from('contacts')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('email_normalized', original.to_email.trim().toLowerCase())
    .eq('opted_out', true)
    .limit(1)
    .maybeSingle();

  if (optedOut) {
    throw new Error('That contact has opted out, so no follow-up is written.');
  }

  let businessName = '';
  if (followUp.lead_id) {
    const { data: lead } = await ctx.admin
      .from('leads')
      .select('business_name, status')
      .eq('id', followUp.lead_id)
      .eq('owner_id', ownerId)
      .maybeSingle();

    const { data: deal } = await ctx.admin
      .from('deals')
      .select('stage')
      .eq('owner_id', ownerId)
      .eq('lead_id', followUp.lead_id)
      .maybeSingle();

    if (lead?.status === 'do_not_contact' || deal?.stage === 'do_not_contact') {
      throw new Error('That lead is marked do not contact, so no follow-up is written.');
    }

    businessName = (lead?.business_name as string | undefined) ?? '';
  }

  let deliveredTitle = '';
  if (followUp.kind === 'recurring' || followUp.kind === 'receipt') {
    const { data: delivered } = await ctx.admin
      .from('deliverables')
      .select('title')
      .eq('owner_id', ownerId)
      .eq('delivery_message_id', original.id)
      .maybeSingle();
    deliveredTitle = (delivered?.title as string | undefined) ?? '';
  }

  const first = original.to_name ? original.to_name.trim().split(/\s+/)[0] : null;
  const greeting = first && first.length >= 2 ? first : 'there';
  const subject = (original.subject.toLowerCase().startsWith('re:')
    ? original.subject
    : `Re: ${original.subject}`
  ).slice(0, 160);

  const subjectLine = deliveredTitle || businessName || 'the work';

  const kindLine =
    followUp.kind === 'receipt'
      ? `I wanted to check that everything in ${subjectLine} opened correctly for you. If a file will not open or something looks wrong, reply and I will fix it.`
      : followUp.kind === 'review'
        ? `I hope ${subjectLine} is working well. If you have a moment, a short honest review would help other small businesses decide whether this is right for them. No pressure, and no incentive — just your own words.`
        : followUp.kind === 'recurring'
          ? `${subjectLine} has been live for a while. If you would like it refreshed for the season or updated with new offers, I can put that together. I will not assume a schedule or a price — tell me what you need and I will quote it before anything starts.`
          : businessName
            ? `Just following up on my note about ${businessName}. If it would help, I can send the details and you can decide from there.`
            : 'Just following up on my note. If it would help, I can send the details and you can decide from there.';

  const body = [
    `Hi ${greeting},`,
    '',
    kindLine,
    '',
    ...(followUp.kind === 'receipt'
      ? ['Thanks,', settings.company_name]
      : [
          'If now is not the time, just reply "not now" and I will close the loop.',
          '',
          'Thanks,',
          settings.company_name,
        ]),
    '',
    'If you would rather not hear from me, reply "unsubscribe" and I will remove this address.',
  ].join('\n');

  const { data: inserted, error: insertError } = await ctx.admin
    .from('outreach_messages')
    .insert({
      owner_id: ownerId,
      lead_id: original.lead_id,
      contact_id: followUp.contact_id,
      to_email: original.to_email,
      to_name: original.to_name,
      subject,
      body,
      status: 'draft',
      idempotency_key: `followup:${followUpId}`,
      is_test: Boolean(original.is_test),
      // A follow-up stays in the arm of the message it follows.
      variant: original.variant,
    })
    .select('id')
    .single();

  if (insertError) {
    if (insertError.code === '23505') return { skipped: true, reason: 'follow_up_draft_exists' };
    throw new Error(`Could not store the follow-up draft: ${insertError.message}`);
  }

  await ctx.admin.rpc('mark_follow_up_drafted', {
    p_id: followUpId,
    p_draft_message_id: inserted.id,
  });

  await chainAutoSend(ctx, settings, inserted.id);

  await ctx.log('info', `Follow-up draft prepared for ${original.to_email} (not sent).`, {
    followUpId,
    messageId: inserted.id,
    kind: followUp.kind,
    autoQueued: settings.auto_send_outreach,
  });

  return { followUpId, messageId: inserted.id, kind: followUp.kind, status: 'draft', sent: false };
};

interface ReplyEventRow {
  id: number;
  message_id: string | null;
  kind: string;
  intent: string | null;
  detail: string | null;
}

/**
 * CLOSER's routine reply draft.
 *
 * A reply draft is built from the stored reply label and the lead's own facts,
 * never from instructions inside the reply. It is a draft: the owner approves
 * it, and every send still passes the same gates as any other email. An opt-out
 * or suppression ends the conversation instead of drafting a reply.
 */
export const closerDraftReply: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const eventId = Number(ctx.job.payload.eventId);
  if (!Number.isInteger(eventId) || eventId <= 0) {
    throw new Error('closer.draft_reply needs an eventId.');
  }

  const { data: eventData, error: eventError } = await ctx.admin
    .from('email_events')
    .select('id, message_id, kind, intent, detail')
    .eq('id', eventId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (eventError) throw new Error(`Could not load the reply: ${eventError.message}`);
  const event = eventData as ReplyEventRow | null;
  if (!event) throw new Error('That reply no longer exists for this owner.');
  if (event.kind !== 'replied') throw new Error('That event is not a reply.');
  if (!event.message_id) throw new Error('The reply is not attached to a message.');
  if (event.intent === 'unsubscribe') {
    throw new Error('The customer opted out; no reply is drafted.');
  }

  const { data: originalData, error: originalError } = await ctx.admin
    .from('outreach_messages')
    .select('id, to_email, to_name, subject, lead_id, contact_id, is_test')
    .eq('id', event.message_id)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (originalError) throw new Error(`Could not load the message: ${originalError.message}`);
  const original = originalData as {
    id: string;
    to_email: string;
    to_name: string | null;
    subject: string;
    lead_id: string | null;
    contact_id: string | null;
    is_test: boolean | null;
  } | null;

  if (!original) throw new Error('The original message no longer exists.');

  const { data: suppressed } = await ctx.admin.rpc('is_email_suppressed', {
    p_owner: ownerId,
    p_email: original.to_email,
  });
  if (suppressed === true) {
    throw new Error('That address is suppressed, so no reply is drafted.');
  }

  const { data: openMessages } = await ctx.admin
    .from('outreach_messages')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('to_email', original.to_email)
    .in('status', ['draft', 'approved', 'sending'])
    .limit(1);

  if ((openMessages ?? []).length > 0) {
    return { skipped: true, reason: 'open_message_exists' };
  }

  const settings = await loadSettings(ctx);
  if (settings.autonomy_mode === 'paused') {
    throw new Error('The company is paused, so no reply was drafted.');
  }

  let businessName = '';
  if (original.lead_id) {
    const { data: lead } = await ctx.admin
      .from('leads')
      .select('business_name')
      .eq('id', original.lead_id)
      .eq('owner_id', ownerId)
      .maybeSingle();
    businessName = (lead?.business_name as string | undefined) ?? '';
  }

  const first = original.to_name ? original.to_name.trim().split(/\s+/)[0] : null;
  const greeting = first && first.length >= 2 ? first : 'there';
  const intent = event.intent ?? 'other';

  // A buying signal gets the offer in writing, with a signed acceptance link.
  // A question or a "not now" does not: nothing is promised that was not asked
  // for, and no price is invented.
  const wantsOffer = intent === 'interested' || intent === 'question';
  const prepared =
    wantsOffer && original.lead_id
      ? await prepareOffer(ctx, ownerId, original.lead_id, businessName)
      : { offer: null, reason: wantsOffer ? 'the reply is not attached to a lead' : null };

  const offer = (prepared as { offer: PreparedOffer | null }).offer;

  const intentLine =
    intent === 'not_interested'
      ? 'Thanks for letting me know. I will close the loop and will not follow up again.'
      : offer
        ? businessName
          ? `Thanks for getting back to me about ${businessName}. Here it is in writing, so you can decide without pressure.`
          : 'Thanks for getting back to me. Here it is in writing, so you can decide without pressure.'
        : intent === 'interested' || intent === 'question'
          ? businessName
            ? `Thanks for getting back to me about ${businessName}. I can set out the scope, price and timing in writing so you can decide without pressure. What is the best way to reach you?`
            : 'Thanks for getting back to me. I can set out the scope, price and timing in writing so you can decide without pressure. What is the best way to reach you?'
          : 'Thanks for the reply. Tell me what you need and I will answer directly.';

  const offerLines = offer
    ? [
        '',
        `${offer.serviceName} for ${businessName || 'your business'} — ${money(offer.amountCents)}, delivered in about ${offer.deliveryDays} days from acceptance.`,
        '',
        'Read it and accept it here:',
        offer.url,
        '',
        'Accepting records your agreement to the scope and price. Nothing is charged on that page: a secure Stripe payment link follows, and the work starts once Stripe confirms the payment.',
      ]
    : wantsOffer
      ? [
          '',
          `I do not have a fixed price for that yet${
            prepared.reason ? ` (${prepared.reason})` : ''
          }, so rather than guess at one: tell me what matters most and I will send a written price before anything starts.`,
        ]
      : [];

  const body = [
    `Hi ${greeting},`,
    '',
    intentLine,
    ...offerLines,
    '',
    'Thanks,',
    settings.company_name,
    '',
    'If you would rather not hear from me, reply "unsubscribe" and I will remove this address.',
  ].join('\n');

  const subject = (original.subject.toLowerCase().startsWith('re:')
    ? original.subject
    : `Re: ${original.subject}`
  ).slice(0, 160);

  const { data: inserted, error: insertError } = await ctx.admin
    .from('outreach_messages')
    .insert({
      owner_id: ownerId,
      lead_id: original.lead_id,
      contact_id: original.contact_id,
      to_email: original.to_email,
      to_name: original.to_name,
      subject,
      body,
      status: 'draft',
      idempotency_key: `reply:${eventId}`,
      is_test: Boolean(original.is_test),
    })
    .select('id')
    .single();

  if (insertError) {
    if (insertError.code === '23505') return { skipped: true, reason: 'reply_draft_exists' };
    throw new Error(`Could not store the reply draft: ${insertError.message}`);
  }

  if (offer && original.lead_id) {
    const { error: dealError } = await ctx.admin
      .from('deals')
      .update({
        stage: 'offer_prepared',
        price_cents: offer.amountCents,
        next_action: 'Offer sent with the acceptance link. Wait for the customer to accept.',
      })
      .eq('owner_id', ownerId)
      .eq('lead_id', original.lead_id)
      .not('stage', 'in', '(won,lost,do_not_contact)');

    if (dealError) {
      await ctx.log('warn', `The offer was written but the deal was not moved: ${dealError.message}`, {
        quoteId: offer.quoteId,
      });
    }
  }

  await chainAutoSend(ctx, settings, inserted.id);

  await ctx.log('info', `CLOSER prepared a reply for ${original.to_email} (not sent).`, {
    eventId,
    messageId: inserted.id,
    intent,
    quoteId: offer?.quoteId ?? null,
    offerReason: prepared.reason,
    autoQueued: settings.auto_send_outreach,
  });

  return {
    eventId,
    messageId: inserted.id,
    intent,
    status: 'draft',
    sent: false,
    quoteId: offer?.quoteId ?? null,
  };
};

/**
 * Evidence behind a first-touch draft: where the lead is, and when its website
 * was last captured. A reply or a follow-up is exempt from the freshness gate,
 * because the customer wrote to us and the message is not a new claim about
 * their site.
 */
async function loadSendContext(
  ctx: JobContext,
  ownerId: string,
  leadId: string | null,
  idempotencyKey: string | null,
): Promise<{ leadLocation: string | null; lastEvidenceAt: string | null; firstTouch: boolean }> {
  const firstTouch = (idempotencyKey ?? '').startsWith('draft:');
  if (!leadId) return { leadLocation: null, lastEvidenceAt: null, firstTouch };

  const { data: lead } = await ctx.admin
    .from('leads')
    .select('location, last_researched_at, verification')
    .eq('id', leadId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  const { data: research } = await ctx.admin
    .from('lead_research')
    .select('captured_at')
    .eq('owner_id', ownerId)
    .eq('lead_id', leadId)
    .order('captured_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const verification = (lead?.verification ?? null) as { checked_at?: unknown } | null;
  const candidates = [
    research?.captured_at,
    typeof verification?.checked_at === 'string' ? verification.checked_at : null,
    lead?.last_researched_at,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);

  candidates.sort((a, b) => Date.parse(b) - Date.parse(a));

  return {
    leadLocation: (lead?.location as string | null) ?? null,
    lastEvidenceAt: candidates[0] ?? null,
    firstTouch,
  };
}

/**
 * Store the breaker trip and one blocked company cycle for the day.
 *
 * The allowance function is the source of truth and is computed from events, so
 * the row here is the durable record the app shows, not the decision itself.
 */
async function noteBreakerTrip(
  ctx: JobContext,
  ownerId: string,
  reason: string,
  state: DeliverabilityState,
): Promise<void> {
  const { error: storeError } = await ctx.admin.rpc('record_email_breaker', {
    p_owner_id: ownerId,
    p_reason: reason,
    p_detail: state,
  });

  if (storeError) {
    await ctx.log('warn', `The breaker tripped but its record was not stored: ${storeError.message}`);
  }

  const day = new Date().toISOString().slice(0, 10);
  const { error: cycleError } = await ctx.admin.rpc('record_company_cycle', {
    p_owner_id: ownerId,
    p_cycle_key: `breaker:${day}`,
    p_status: 'blocked',
    p_decision: 'relay.breaker',
    p_detail: { reason, ...state, jobId: ctx.job.id },
  });

  if (cycleError) {
    await ctx.log('warn', `The breaker cycle was not recorded: ${cycleError.message}`);
  }
}

export const relaySendEmail: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const messageId = typeof ctx.job.payload.messageId === 'string' ? ctx.job.payload.messageId : '';
  if (!messageId) throw new Error('relay.send_email needs a messageId.');

  const settings = await loadSettings(ctx);

  const { data: message, error: messageError } = await ctx.admin
    .from('outreach_messages')
    .select('id, status, to_email, subject, body, lead_id, idempotency_key')
    .eq('id', messageId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (messageError) throw new Error(`Could not load the message: ${messageError.message}`);
  if (!message) throw new Error('That message no longer exists for this owner.');

  if (message.status === 'sent') {
    return { skipped: true, reason: 'already_sent' };
  }
  if (message.status !== 'approved') {
    throw new Error(`Message status is "${message.status}"; only an approved draft can be sent.`);
  }

  const { data: account, error: accountError } = await ctx.admin
    .from('email_accounts')
    .select('from_name, from_email, reply_to, inbox_id, verified, enabled')
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (accountError) throw new Error(`Could not read the sending account: ${accountError.message}`);

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { count: sentToday } = await ctx.admin
    .from('outreach_messages')
    .select('id', { count: 'exact', head: true })
    .eq('owner_id', ownerId)
    .eq('status', 'sent')
    .gte('sent_at', startOfDay.toISOString());

  // The rolling seven-day limit. One reader decides it (email_send_allowance),
  // so the app's limit panel and the send gate cannot disagree.
  const { data: allowanceData } = await ctx.admin.rpc('email_send_allowance', {
    p_owner_id: ownerId,
  });
  const allowance = (allowanceData ?? null) as
    | {
        /** The cap that applies: the owner's number, or the ramp step when lower. */
        dailyCap?: number;
        weeklyCap?: number;
        sentThisWeek?: number;
        breaker?: DeliverabilityState | null;
        senderNameSet?: boolean;
        postalAddressSet?: boolean;
      }
    | null;

  const { data: suppressed } = await ctx.admin.rpc('is_email_suppressed', {
    p_owner: ownerId,
    p_email: message.to_email,
  });

  const evidence = await loadSendContext(
    ctx,
    ownerId,
    (message.lead_id as string | null) ?? null,
    (message.idempotency_key as string | null) ?? null,
  );

  const provider = emailProviderStatus();

  const blocked = sendBlockedReason({
    emailEnabled: settings.email_enabled,
    autonomyMode: settings.autonomy_mode,
    accountEnabled: Boolean(account?.enabled),
    accountVerified: Boolean(account?.verified),
    suppressed: suppressed === true,
    sentToday: sentToday ?? 0,
    dailyCap: allowance?.dailyCap ?? settings.daily_email_cap,
    sentThisWeek: allowance?.sentThisWeek ?? 0,
    weeklyCap: allowance?.weeklyCap,
    providerConfigured: provider.configured,
    senderName: settings.sender_name,
    postalAddress: settings.postal_address,
    deliverability: allowance?.breaker ?? null,
    lastEvidenceAt: evidence.lastEvidenceAt,
    requiresFreshness: evidence.firstTouch,
    leadLocation: evidence.leadLocation,
    geography: settings.geography,
    requiresGeography: evidence.firstTouch,
  });

  if (blocked) {
    // A gate is not a delivery attempt: the message stays approved and no attempt
    // is consumed, so it can go out once the owner fixes the blocker.
    const breaker = allowance?.breaker ?? null;
    const breakerReason = deliverabilityBlockedReason(breaker);
    if (breaker && breakerReason) {
      await noteBreakerTrip(ctx, ownerId, breakerReason, breaker);
    } else if (blocked.includes('was captured')) {
      // Stale evidence: ask SENTINEL to re-check the page, once per lead per day.
      if (message.lead_id) {
        const day = new Date().toISOString().slice(0, 10);
        const { error: requeueError } = await ctx.admin.rpc('enqueue_agent_job', {
          p_kind: 'sentinel.verify_lead',
          p_payload: { leadId: message.lead_id, refresh: true },
          p_idempotency_key: `reverify:${message.lead_id}:${day}`,
          p_priority: 120,
          p_owner_id: ownerId,
        });
        if (requeueError) {
          await ctx.log('warn', `Could not queue a re-check of the stale lead: ${requeueError.message}`, {
            messageId,
          });
        }
      }
    }

    await ctx.log('warn', `Send blocked: ${blocked}`, { messageId });
    throw new Error(blocked);
  }

  // The breaker has cleared: drop the stored trip so the app stops showing it.
  if (allowance?.breaker && allowance.breaker.complaints === 0) {
    await ctx.admin.rpc('clear_email_breaker', { p_owner_id: ownerId });
  }

  // Footer and unsubscribe header are added here, by code, at send time.
  const body = appendComplianceFooter(message.body, {
    companyName: settings.company_name,
    senderName: settings.sender_name,
    postalAddress: settings.postal_address,
  });
  const headers = unsubscribeHeaders(account?.reply_to ?? settings.reply_to ?? null);

  if (!account?.inbox_id) {
    throw new Error('The sending account has no inbox id, so AgentMail cannot be addressed.');
  }

  const { data: claimed, error: claimError } = await ctx.admin.rpc('claim_outreach_message', {
    p_message_id: messageId,
    p_worker_id: `outreach-${ctx.job.id}`,
  });

  if (claimError) throw new Error(`Could not claim the message: ${claimError.message}`);

  const claimedRow = (Array.isArray(claimed) ? claimed[0] : claimed) as { id?: string } | null;
  if (!claimedRow?.id) return { skipped: true, reason: 'claim_lost' };

  try {
    const result = await sendEmail({
      inboxId: account.inbox_id,
      to: message.to_email,
      subject: message.subject,
      text: body,
      replyTo: account.reply_to ?? settings.reply_to ?? null,
      headers,
    });

    await ctx.admin.rpc('mark_outreach_sent', {
      p_id: messageId,
      p_provider_message_id: result.providerMessageId,
      p_provider_thread_id: result.providerThreadId,
    });

    await ctx.admin.from('agent_events').insert({
      owner_id: ownerId,
      job_id: ctx.job.id,
      kind: 'relay.send_email',
      level: 'info',
      message: `Email sent to ${message.to_email}.`,
      data: { messageId, providerMessageId: result.providerMessageId },
    });

    if (message.lead_id) {
      await ctx.admin
        .from('deals')
        .update({ stage: 'contacted', next_action: 'Wait for a reply, then follow up once.' })
        .eq('owner_id', ownerId)
        .eq('lead_id', message.lead_id)
        .in('stage', ['qualified', 'researched']);
    }

    return { sent: true, messageId, providerMessageId: result.providerMessageId };
  } catch (error) {
    const reason =
      error instanceof ProviderNotConfigured
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);

    await ctx.admin.rpc('mark_outreach_failed', { p_id: messageId, p_reason: reason });
    await ctx.log('error', `Send failed: ${reason}`, { messageId });
    throw error;
  }
};

/**
 * Approve and send one draft the loop wrote.
 *
 * The switch, the mode, the email toggle, the daily cap, suppression and the
 * verified sender are all re-checked here, in the same order a manual send goes
 * through. Turning auto-send off stops the next draft even if it is already
 * queued, because this handler reads the switch itself.
 */
export const relayAutoSend: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const messageId = typeof ctx.job.payload.messageId === 'string' ? ctx.job.payload.messageId : '';
  if (!messageId) throw new Error('relay.auto_send needs a messageId.');

  const settings = await loadSettings(ctx);

  if (!settings.auto_send_outreach) return { skipped: true, reason: 'auto_send_off' };
  if (!settings.email_enabled) return { skipped: true, reason: 'email_off' };
  if (!OUTREACH_MODES.has(settings.autonomy_mode)) {
    return { skipped: true, reason: 'mode_too_low', mode: settings.autonomy_mode };
  }

  const { data: message, error } = await ctx.admin
    .from('outreach_messages')
    .select('id, status')
    .eq('id', messageId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) throw new Error(`Could not load the draft: ${error.message}`);
  if (!message) throw new Error('That draft no longer exists for this owner.');
  if (message.status === 'sent') return { skipped: true, reason: 'already_sent' };
  if (message.status !== 'draft') return { skipped: true, reason: `status_${message.status}` };

  const { error: approveError } = await ctx.admin
    .from('outreach_messages')
    .update({
      status: 'approved',
      approved_at: new Date().toISOString(),
      failed_reason: null,
    })
    .eq('id', messageId)
    .eq('owner_id', ownerId)
    .eq('status', 'draft');

  if (approveError) throw new Error(`Could not approve the draft: ${approveError.message}`);

  await ctx.log('info', 'NOVA approved its own draft; the send gates decide whether it goes.', {
    messageId,
  });

  return await relaySendEmail({
    ...ctx,
    job: { ...ctx.job, payload: { ...ctx.job.payload, messageId } },
  });
};
