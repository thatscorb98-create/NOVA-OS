import type { JobContext, JobHandler } from '../jobs.ts';
import { openCheckoutSession } from '../checkout.ts';
import { emailProviderStatus, ProviderNotConfigured, sendEmail } from '../providers/agentmail.ts';

/**
 * Phase 10: send the payment link for a quote the customer accepted.
 *
 *   relay.send_checkout → open (or reuse) the Stripe session, then email it
 *
 * This is transactional mail to a customer who already agreed to the offer, so
 * it does not consume the outreach daily cap. It still needs the owner's email
 * switch, a verified sending account and a configured provider, and it never
 * records a payment: Stripe's signed webhook does that.
 *
 * The link is stored on the email row. A retry finds the sent row and stops, so
 * a customer cannot receive two different payment links for one quote.
 */

interface QuoteRow {
  id: string;
  lead_id: string | null;
  title: string;
  amount_cents: number;
  currency: string;
}

interface SettingsRow {
  autonomy_mode: string;
  email_enabled: boolean;
  company_name: string;
}

interface AccountRow {
  from_name: string | null;
  reply_to: string | null;
  inbox_id: string | null;
  verified: boolean;
  enabled: boolean;
}

interface MessageRow {
  id: string;
  status: string;
}

function money(cents: number, currency: string): string {
  const symbol = currency.toLowerCase() === 'usd' ? '$' : `${currency.toUpperCase()} `;
  return `${symbol}${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

export const relaySendCheckout: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const quoteId = typeof ctx.job.payload.quoteId === 'string' ? ctx.job.payload.quoteId : '';
  if (!quoteId) throw new Error('relay.send_checkout needs a quoteId.');

  const { data: quoteData, error: quoteError } = await ctx.admin
    .from('quotes')
    .select('id, lead_id, title, amount_cents, currency')
    .eq('id', quoteId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (quoteError) throw new Error(`Could not load the quote: ${quoteError.message}`);
  const quote = quoteData as QuoteRow | null;
  if (!quote) throw new Error('That quote no longer exists for this owner.');

  const key = `checkout:${quote.id}`;
  const { data: existing } = await ctx.admin
    .from('outreach_messages')
    .select('id, status')
    .eq('owner_id', ownerId)
    .eq('idempotency_key', key)
    .maybeSingle();

  const previous = existing as MessageRow | null;
  if (previous?.status === 'sent') {
    return { skipped: true, reason: 'already_sent', messageId: previous.id };
  }

  const { data: settingsData, error: settingsError } = await ctx.admin
    .from('business_settings')
    .select('autonomy_mode, email_enabled, company_name')
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (settingsError) throw new Error(`Could not read business settings: ${settingsError.message}`);
  if (!settingsData) throw new Error('No business settings exist for this owner yet.');
  const settings = settingsData as SettingsRow;

  if (settings.autonomy_mode === 'paused') {
    throw new Error('The company is paused, so no payment link was sent.');
  }
  if (!settings.email_enabled) {
    throw new Error('Email is switched off, so no payment link was sent.');
  }

  const provider = emailProviderStatus();
  if (!provider.configured) throw new Error(provider.reason);

  const { data: accountData, error: accountError } = await ctx.admin
    .from('email_accounts')
    .select('from_name, reply_to, inbox_id, verified, enabled')
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (accountError) throw new Error(`Could not read the sending account: ${accountError.message}`);
  if (!accountData) throw new Error('No sending account exists for this owner.');
  const sender = accountData as AccountRow;

  if (!sender.enabled || !sender.verified) {
    throw new Error('The sending account is not enabled and verified, so nothing was sent.');
  }
  if (!sender.inbox_id) {
    throw new Error('The sending account has no inbox id, so AgentMail cannot be addressed.');
  }

  const { data: contact, error: contactError } = quote.lead_id
    ? await ctx.admin
        .from('contacts')
        .select('id, name, email, email_normalized, opted_out')
        .eq('owner_id', ownerId)
        .eq('lead_id', quote.lead_id)
        .not('email', 'is', null)
        .order('opted_out', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()
    : { data: null, error: null };

  if (contactError) throw new Error(`Could not read the contact: ${contactError.message}`);
  if (!contact?.email) {
    throw new Error('This customer has no contact email, so the payment link cannot be sent.');
  }

  const toEmail = String(contact.email_normalized ?? contact.email).trim().toLowerCase();
  const toName = String(contact.name ?? '').trim();

  const { data: suppressed } = await ctx.admin.rpc('is_email_suppressed', {
    p_owner: ownerId,
    p_email: toEmail,
  });
  if (suppressed === true) {
    throw new Error('That address is on the suppression list, so no payment link was sent.');
  }

  // Opening the session comes first: a customer is only emailed a link that
  // Stripe actually issued.
  const session = await openCheckoutSession(ctx.admin, ownerId, quote.id);

  const greeting = toName.split(/\s+/)[0];
  const subject = `Payment link for ${quote.title}`;
  const body = [
    `Hi ${greeting && greeting.length >= 2 ? greeting : 'there'},`,
    '',
    `You accepted the offer for ${quote.title} at ${money(quote.amount_cents, quote.currency)}.`,
    '',
    'Here is the secure payment link:',
    session.url,
    '',
    `This checkout is handled by Stripe (${session.mode} mode)${
      session.expiresAt ? ` and expires on ${new Date(session.expiresAt).toUTCString()}` : ''
    }. Your card details never reach us.`,
    '',
    'As soon as Stripe confirms the payment, the work starts and the finished files come back to this address.',
    '',
    settings.company_name || sender.from_name || '',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  let messageId = previous?.id ?? '';
  if (messageId) {
    const { error: updateError } = await ctx.admin
      .from('outreach_messages')
      .update({
        to_email: toEmail,
        to_name: toName || null,
        subject,
        body,
        status: 'approved',
        failed_reason: null,
        approved_at: new Date().toISOString(),
      })
      .eq('id', messageId)
      .eq('owner_id', ownerId)
      .in('status', ['failed', 'cancelled']);
    if (updateError) throw new Error(`Could not prepare the payment email: ${updateError.message}`);
  } else {
    const { data: inserted, error: insertError } = await ctx.admin
      .from('outreach_messages')
      .insert({
        owner_id: ownerId,
        lead_id: quote.lead_id,
        contact_id: contact.id,
        to_email: toEmail,
        to_name: toName || null,
        subject,
        body,
        status: 'approved',
        idempotency_key: key,
        approved_at: new Date().toISOString(),
      })
      .select('id')
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        return { skipped: true, reason: 'payment_email_exists', quoteId: quote.id };
      }
      throw new Error(`Could not store the payment email: ${insertError.message}`);
    }
    messageId = inserted.id;
  }

  const { data: claimed, error: claimError } = await ctx.admin.rpc('claim_outreach_message', {
    p_message_id: messageId,
    p_worker_id: `checkout-${ctx.job.id}`,
  });
  if (claimError) throw new Error(`Could not claim the payment email: ${claimError.message}`);

  const claimedRow = (Array.isArray(claimed) ? claimed[0] : claimed) as { id?: string } | null;
  if (!claimedRow?.id) {
    return { skipped: true, reason: 'claim_lost', messageId, quoteId: quote.id };
  }

  try {
    const result = await sendEmail({
      inboxId: sender.inbox_id,
      to: toEmail,
      subject,
      text: body,
      replyTo: sender.reply_to ?? null,
    });

    await ctx.admin.rpc('mark_outreach_sent', {
      p_id: messageId,
      p_provider_message_id: result.providerMessageId,
      p_provider_thread_id: result.providerThreadId,
    });

    await ctx.admin
      .from('deals')
      .update({
        stage: 'ready_to_purchase',
        next_action: 'Payment link sent. Stripe must confirm the payment before the order exists.',
      })
      .eq('owner_id', ownerId)
      .eq('lead_id', quote.lead_id)
      .not('stage', 'in', '(won,lost,do_not_contact)');

    await ctx.log('info', `Payment link sent to ${toEmail} for ${quote.title}.`, {
      quoteId: quote.id,
      intentId: session.intentId,
      mode: session.mode,
      messageId,
    });

    return {
      sent: true,
      quoteId: quote.id,
      intentId: session.intentId,
      mode: session.mode,
      messageId,
      expiresAt: session.expiresAt,
    };
  } catch (error) {
    const reason =
      error instanceof ProviderNotConfigured
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);

    await ctx.admin.rpc('mark_outreach_failed', { p_id: messageId, p_reason: reason });
    await ctx.log('error', `Payment link failed: ${reason}`, { quoteId: quote.id, messageId });
    throw error;
  }
};
