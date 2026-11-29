import type { JobContext, JobHandler } from '../jobs.ts';
import {
  emailProviderStatus,
  listInboxMessages,
  ProviderNotConfigured,
  type InboxMessage,
} from '../providers/agentmail.ts';

/**
 * Inbox reply polling.
 *
 * AgentMail's webhook is the primary path and the webhook, not this job, is what
 * a live account should use. This job is the fallback that keeps the loop honest
 * when the hook is not configured or drops an event: it reads the inbox, matches
 * a reply to one of *our* sends by the provider reference only, and records it
 * through the same `record_email_event` function the webhook uses.
 *
 * Rules it does not break:
 *   * Never guess from a sender address. A reply with no `in_reply_to` is left
 *     alone and reported as unmatched.
 *   * Never re-record a reply. The provider message id is checked against
 *     `email_events` before the write.
 *   * Never send. This job only reads and records.
 */

/** "Display Name <user@example.com>" → "user@example.com", lowercased. */
export function senderAddress(raw: string): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  const inside = value.match(/<([^>]+)>/);
  return (inside?.[1] ?? value).trim().toLowerCase();
}

function bareId(value: string): string {
  return (value ?? '').trim().replace(/^<+/, '').replace(/>+$/, '');
}

/** The provider-id spellings a reply's `in_reply_to` may carry. */
export function replyCandidates(inReplyTo: string): string[] {
  const bare = bareId(inReplyTo);
  if (!bare) return [];
  return [...new Set([inReplyTo.trim(), bare, `<${bare}>`])].filter(Boolean);
}

/**
 * Keep only messages that are inbound replies to something: not our own sends,
 * and carrying a parent message id. Pure, so the rule is testable.
 */
export function inboundReplies(messages: InboxMessage[], ownAddresses: string[]): InboxMessage[] {
  const own = new Set(ownAddresses.map((address) => senderAddress(address)).filter(Boolean));

  return messages.filter((message) => {
    const from = senderAddress(message.from);
    if (!from || own.has(from)) return false;
    return bareId(message.inReplyTo).length > 0;
  });
}

export const closerCheckInbox: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;

  const provider = emailProviderStatus();
  if (!provider.configured) {
    await ctx.log('warn', `Inbox check skipped: ${provider.reason}`);
    return { skipped: true, reason: 'provider_not_configured' };
  }

  const { data: account, error: accountError } = await ctx.admin
    .from('email_accounts')
    .select('from_email, inbox_id, enabled, verified')
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (accountError) throw new Error(`Could not read the sending account: ${accountError.message}`);

  if (!account?.inbox_id || !account?.verified || !account?.enabled) {
    await ctx.log('warn', 'Inbox check skipped: the sending account is not configured and verified.');
    return { skipped: true, reason: 'account_not_ready' };
  }

  const ownAddresses = [account.from_email as string].filter(Boolean);

  let messages: InboxMessage[];
  try {
    messages = await listInboxMessages({
      inboxId: account.inbox_id as string,
      limit: typeof ctx.job.payload.limit === 'number' ? ctx.job.payload.limit : 25,
    });
  } catch (error) {
    const reason =
      error instanceof ProviderNotConfigured
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);
    await ctx.log('error', `Inbox read failed: ${reason}`);
    throw error;
  }

  const replies = inboundReplies(messages, ownAddresses);

  let recorded = 0;
  let duplicate = 0;
  let unmatched = 0;
  const failures: string[] = [];

  for (const reply of replies) {
    const candidates = replyCandidates(reply.inReplyTo);

    const { data: ourMessage, error: lookupError } = await ctx.admin
      .from('outreach_messages')
      .select('id, status')
      .eq('owner_id', ownerId)
      .in('provider_message_id', candidates)
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      failures.push(`${reply.providerMessageId}: ${lookupError.message}`);
      continue;
    }

    if (!ourMessage) {
      // No reference to one of our sends. Record nothing rather than attaching
      // someone else's conversation to a lead.
      unmatched += 1;
      continue;
    }

    const { data: seen } = await ctx.admin
      .from('email_events')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('message_id', ourMessage.id as string)
      .contains('payload', { provider_message_id: reply.providerMessageId })
      .limit(1);

    if ((seen ?? []).length > 0) {
      duplicate += 1;
      continue;
    }

    const { error: recordError } = await ctx.admin.rpc('record_email_event', {
      p_message_id: ourMessage.id,
      p_kind: 'replied',
      p_detail: reply.subject.slice(0, 500) || null,
      p_text: reply.text.slice(0, 4000) || null,
      p_payload: {
        provider_message_id: reply.providerMessageId,
        in_reply_to: reply.inReplyTo,
        from: reply.from,
        subject: reply.subject,
        source: 'inbox_poll',
      },
    });

    if (recordError) {
      failures.push(`${reply.providerMessageId}: ${recordError.message}`);
      continue;
    }

    recorded += 1;
  }

  await ctx.log(
    failures.length > 0 ? 'warn' : 'info',
    `Inbox check: ${messages.length} read, ${replies.length} replies, ${recorded} new.`,
    { messages: messages.length, replies: replies.length, recorded, duplicate, unmatched, failures: failures.length },
  );

  return {
    read: messages.length,
    replies: replies.length,
    recorded,
    duplicate,
    unmatched,
    failures,
  };
};
