import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

import { env } from './supabase.ts';

/**
 * Opening a Stripe checkout, shared by the payments function and the loop.
 *
 * The rules are the same wherever the call comes from, so they live here once:
 *   * the quote must be accepted by the customer, unexpired, and worth something
 *   * payments must be live for the owner
 *   * a live Stripe key is refused unless live mode was switched on
 *   * one live session per payment record: a retry reuses the stored link
 *
 * The Stripe secret key never leaves this module: it is read from function
 * secrets, used for one request, and never returned or stored.
 */

export interface CheckoutSession {
  url: string;
  intentId: string;
  mode: 'live' | 'test';
  expiresAt: string | null;
  reused: boolean;
}

interface QuoteRow {
  id: string;
  owner_id: string;
  lead_id: string | null;
  title: string;
  amount_cents: number;
  currency: string;
  status: string;
  expires_at: string | null;
}

interface IntentRow {
  id: string;
  status: string;
  amount_cents: number;
  currency: string;
  checkout_url: string | null;
  checkout_session_id: string | null;
  checkout_expires_at: string | null;
}

interface SettingsRow {
  payments_live: boolean;
  stripe_live_mode: boolean;
}

export async function openCheckoutSession(
  admin: SupabaseClient,
  ownerId: string,
  quoteId: string,
): Promise<CheckoutSession> {
  const key = env('STRIPE_SECRET_KEY');
  if (!key) {
    throw new Error(
      'No payment provider is connected: STRIPE_SECRET_KEY is not set, so no checkout link was created.',
    );
  }
  if (!key.startsWith('sk_test_') && !key.startsWith('sk_live_')) {
    throw new Error('The configured Stripe key is not a secret key (sk_test_… or sk_live_…).');
  }

  const { data: quoteData, error: quoteError } = await admin
    .from('quotes')
    .select('id, owner_id, lead_id, title, amount_cents, currency, status, expires_at')
    .eq('id', quoteId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (quoteError) throw new Error(`Could not read the quote: ${quoteError.message}`);

  const quote = quoteData as QuoteRow | null;
  if (!quote) throw new Error('That quote no longer exists for this owner.');

  if (quote.status !== 'accepted') {
    throw new Error(
      `The quote is "${quote.status}". A payment link exists only after the customer accepts the scope and price.`,
    );
  }

  if (quote.expires_at && Date.parse(quote.expires_at) <= Date.now() + 31 * 60 * 1000) {
    throw new Error('This quote expires too soon for a Stripe checkout (30 minutes minimum).');
  }

  const { data: settingsData, error: settingsError } = await admin
    .from('business_settings')
    .select('payments_live, stripe_live_mode')
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (settingsError) throw new Error(`Could not read company settings: ${settingsError.message}`);

  const settings = settingsData as SettingsRow | null;
  if (!settings?.payments_live) {
    throw new Error('Payments are switched off, so no checkout link was created.');
  }

  const liveKey = key.startsWith('sk_live_');
  if (liveKey && !settings.stripe_live_mode) {
    throw new Error(
      'A live Stripe key is configured but live mode is off, so no live checkout was created.',
    );
  }

  const { data: intentData, error: intentError } = await admin.rpc('create_checkout_intent', {
    p_quote_id: quote.id,
  });

  if (intentError) throw new Error(intentError.message);

  let intent = (Array.isArray(intentData) ? intentData[0] : intentData) as IntentRow | null;
  if (!intent?.id) throw new Error('The database returned no payment record.');

  if (
    intent.checkout_url &&
    intent.status === 'checkout_created' &&
    (!intent.checkout_expires_at || Date.parse(intent.checkout_expires_at) > Date.now() + 5 * 60 * 1000)
  ) {
    return {
      url: intent.checkout_url,
      intentId: intent.id,
      mode: liveKey ? 'live' : 'test',
      expiresAt: intent.checkout_expires_at,
      reused: true,
    };
  }

  const base = `${env('SUPABASE_URL')}/functions/v1/payments`;
  const expiresAt = Math.floor(
    Math.min(
      Date.now() + 24 * 60 * 60 * 1000,
      quote.expires_at ? Date.parse(quote.expires_at) : Number.POSITIVE_INFINITY,
    ) / 1000,
  );

  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('client_reference_id', intent.id);
  form.set('success_url', `${base}?checkout=success&session_id={CHECKOUT_SESSION_ID}`);
  form.set('cancel_url', `${base}?checkout=cancelled`);
  form.set('expires_at', String(expiresAt));
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', quote.currency);
  form.set('line_items[0][price_data][unit_amount]', String(quote.amount_cents));
  form.set('line_items[0][price_data][product_data][name]', quote.title.slice(0, 240));
  form.set('metadata[intent_id]', intent.id);
  form.set('metadata[quote_id]', quote.id);
  form.set('metadata[owner_id]', quote.owner_id);
  form.set('payment_intent_data[metadata][intent_id]', intent.id);
  form.set('payment_intent_data[metadata][quote_id]', quote.id);

  // Keep Stripe's {CHECKOUT_SESSION_ID} literal; only the rest is form-encoded.
  const requestBody = form
    .toString()
    .replace('%7BCHECKOUT_SESSION_ID%7D', '{CHECKOUT_SESSION_ID}');

  let session: {
    id?: string;
    url?: string;
    expires_at?: number;
    error?: { message?: string };
  };

  try {
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': `nova-checkout-${intent.id}-${expiresAt}`,
      },
      body: requestBody,
    });

    session = (await response.json()) as typeof session;

    if (!response.ok || !session.id || !session.url) {
      const message = session.error?.message ?? `Stripe returned ${response.status}.`;
      throw new Error(`Stripe did not create the checkout: ${message}`);
    }
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    throw new Error(message.startsWith('Stripe did not') ? message : `Could not reach Stripe: ${message}`);
  }

  const sessionExpiry = session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null;

  const { data: attached, error: attachError } = await admin.rpc('attach_checkout_session', {
    p_intent_id: intent.id,
    p_session_id: session.id,
    p_url: session.url,
    p_expires_at: sessionExpiry,
  });

  if (attachError) throw new Error(`Could not store the checkout link: ${attachError.message}`);

  const intentId = intent.id;
  intent = (Array.isArray(attached) ? attached[0] : attached) as IntentRow | null;

  return {
    url: intent?.checkout_url ?? session.url,
    intentId: intent?.id ?? intentId,
    mode: liveKey ? 'live' : 'test',
    expiresAt: sessionExpiry ?? intent?.checkout_expires_at ?? null,
    reused: false,
  };
}
