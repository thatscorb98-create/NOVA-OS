import { resolveCaller } from '../_shared/auth.ts';
import { fail, json, methodNotAllowed, preflight } from '../_shared/http.ts';
import { adminClient, SERVICE_VERSION } from '../_shared/supabase.ts';

/**
 * Provider event hook.
 *
 * Called by the email provider (or by the owner's own relay) with the shared
 * worker secret. Events are recorded verbatim, and anything that means "do not
 * contact this address again" goes straight onto the suppression list, which
 * also cancels that address's open drafts.
 *
 * Two shapes are accepted:
 *   * the small relay shape: { type, messageId, providerMessageId, to, text }
 *   * AgentMail's Svix event: { event_type, event_id, message: { ... } }
 *
 * AgentMail lets an endpoint carry custom headers, so the same
 * `x-worker-secret` header authenticates both. The handler never trusts the
 * body for ownership: the message is looked up in our own table, and the owner
 * comes from that row.
 */

interface EventBody {
  type?: string;
  event_type?: string;
  event_id?: string;
  message?: AgentMailMessage;
  messageId?: string;
  providerMessageId?: string;
  to?: string;
  reason?: string;
  detail?: string;
  /** The reply text, when the provider supplies it. Only used for intent labels. */
  text?: string;
}

interface AgentMailMessage {
  message_id?: string;
  in_reply_to?: string;
  thread_id?: string;
  from?: string;
  to?: string[] | string;
  subject?: string;
  text?: string;
  extracted_text?: string;
  html?: string;
  timestamp?: string;
}

const HANDLED_AGENTMAIL_EVENTS = new Set([
  'message.received',
  'message.received.spam',
  'message.received.blocked',
  'message.received.unauthenticated',
  'message.delivered',
  'message.bounced',
  'message.rejected',
  'message.complained',
]);

const KIND_BY_TYPE: Record<
  string,
  'delivered' | 'bounced' | 'complained' | 'replied' | 'unsubscribed' | 'other'
> = {
  delivered: 'delivered',
  delivery: 'delivered',
  'message.delivered': 'delivered',
  bounce: 'bounced',
  bounced: 'bounced',
  'message.bounced': 'bounced',
  'message.rejected': 'bounced',
  complaint: 'complained',
  complained: 'complained',
  spam: 'complained',
  'message.complained': 'complained',
  'message.received.spam': 'complained',
  'message.received.blocked': 'other',
  'message.received.unauthenticated': 'other',
  reply: 'replied',
  replied: 'replied',
  'message.received': 'replied',
  unsubscribe: 'unsubscribed',
  unsubscribed: 'unsubscribed',
};

function normalizeProviderId(value: string | undefined): string {
  return (value ?? '').trim().replace(/^<+/, '').replace(/>+$/, '');
}

function providerCandidates(value: string | undefined): string[] {
  const raw = (value ?? '').trim();
  if (!raw) return [];
  const bare = normalizeProviderId(raw);
  return [...new Set([raw, bare, bare ? `<${bare}>` : ''])].filter(Boolean);
}

function firstAddress(value: string[] | string | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return '';
  const inside = raw.match(/<([^>]+)>/);
  return (inside?.[1] ?? raw).trim().toLowerCase();
}

function replyText(body: EventBody): string {
  const message = body.message;
  return (
    body.text ??
    message?.text ??
    message?.extracted_text ??
    (message?.html ? message.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') : '') ??
    ''
  );
}

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  if (req.method !== 'POST') return methodNotAllowed();

  const caller = await resolveCaller(req);
  if (!caller) return fail('Not authorized.', 401);
  if (caller.mode === 'user') {
    return fail('This hook accepts the cron secret or the service role only.', 403);
  }

  let body: EventBody;
  try {
    body = (await req.json()) as EventBody;
  } catch {
    return fail('A JSON body is required.');
  }

  const eventType = (body.event_type ?? body.type ?? '').toLowerCase();
  const kind = KIND_BY_TYPE[eventType] ?? 'other';
  const isAgentMail = Boolean(body.event_type && body.message);

  if (isAgentMail && !HANDLED_AGENTMAIL_EVENTS.has(eventType)) {
    return json({
      ok: true,
      ignored: true,
      reason: `unhandled event ${eventType}`,
      version: SERVICE_VERSION,
    });
  }

  try {
    const admin = adminClient();

    // Ignore AgentMail redeliveries before touching the event table. The
    // provider retries at least once, and a duplicate reply is not a new lead.
    if (isAgentMail && body.event_id) {
      const { data: duplicate } = await admin
        .from('email_events')
        .select('id')
        .contains('payload', { event_id: body.event_id })
        .limit(1);

      if ((duplicate ?? []).length > 0) {
        return json({ ok: true, ignored: true, reason: 'duplicate event', version: SERVICE_VERSION });
      }
    }

    const query = admin
      .from('outreach_messages')
      .select('id, owner_id, to_email, lead_id, status')
      .limit(1);

    let lookup;
    if (body.messageId) {
      lookup = await query.eq('id', body.messageId);
    } else {
      const agentMailRef = isAgentMail
        ? kind === 'replied'
          ? body.message?.in_reply_to
          : body.message?.message_id
        : body.providerMessageId;
      const candidates = providerCandidates(agentMailRef);

      if (candidates.length > 0) {
        lookup = await query.in('provider_message_id', candidates);
      } else if (kind === 'replied') {
        // A reply without the parent id cannot be attached to one of our sends
        // safely. Never guess from the recipient address.
        lookup = null;
      } else {
        const to = firstAddress(body.message?.to ?? body.to);
        lookup = to ? await query.eq('to_email', to) : null;
      }
    }

    if (!lookup) {
      return json({ ok: true, ignored: true, reason: 'no provider reference', version: SERVICE_VERSION });
    }

    const { data: rows, error: lookupError } = lookup;
    if (lookupError) throw new Error(lookupError.message);

    const message = (rows ?? [])[0] as
      | { id: string; owner_id: string; to_email: string; lead_id: string | null; status: string }
      | undefined;

    if (!message) {
      // Nothing of ours matches; record nothing rather than inventing a row.
      return json({ ok: true, ignored: true, reason: 'unknown message', version: SERVICE_VERSION });
    }

    const detail = isAgentMail
      ? (body.message?.subject ?? body.detail ?? body.reason ?? body.event_type ?? '').slice(0, 500)
      : (body.detail ?? body.reason ?? '').slice(0, 500);

    // One database function owns the write path: it appends the event, derives a
    // deterministic intent from the reply text, suppresses an opt-out and moves
    // the deal only on a real reply. The handler never decides ownership.
    const { data: recorded, error: recordError } = await admin.rpc('record_email_event', {
      p_message_id: message.id,
      p_kind: kind,
      p_detail: detail || null,
      p_text: replyText(body).slice(0, 4000) || null,
      p_payload: body,
    });

    if (recordError) throw new Error(recordError.message);

    const result = (recorded ?? {}) as { intent?: string; suppressed?: boolean };

    return json({
      ok: true,
      kind,
      messageId: message.id,
      intent: result.intent ?? 'other',
      suppressed: result.suppressed === true,
      version: SERVICE_VERSION,
    });
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return fail(message, 500);
  }
});
