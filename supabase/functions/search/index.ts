import { resolveCaller } from '../_shared/auth.ts';
import { fail, json, methodNotAllowed, preflight } from '../_shared/http.ts';
import {
  ProviderNotConfigured,
  searchBusinesses,
  searchProviderStatus,
} from '../_shared/providers/search.ts';
import { SERVICE_VERSION } from '../_shared/supabase.ts';

/**
 * Live web search for the chat tools.
 *
 * The provider key stays a function secret: the app calls this endpoint with the
 * owner's session and never holds TAVILY_API_KEY or BRAVE_SEARCH_API_KEY. A
 * signed-in owner (or the service/cron caller) spends the owner's own quota;
 * everyone else is refused before any request leaves Supabase.
 *
 * The provider is chosen in secrets, not in the body:
 *   SEARCH_PROVIDER=tavily  TAVILY_API_KEY=…
 *   SEARCH_PROVIDER=brave   BRAVE_SEARCH_API_KEY=…
 */
Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  if (req.method !== 'POST') return methodNotAllowed();

  const caller = await resolveCaller(req);
  if (!caller) return fail('Sign in to use live search.', 401);
  if (caller.mode === 'cron') return fail('This endpoint needs an owner session.', 403);

  const status = searchProviderStatus();
  if (!status.configured) return fail(status.reason, 400);

  let body: { query?: unknown; limit?: unknown };
  try {
    body = (await req.json()) as { query?: unknown; limit?: unknown };
  } catch {
    return fail('A JSON body is required.');
  }

  const query = typeof body.query === 'string' ? body.query.trim() : '';
  if (query.length < 2) return fail('A search query of at least 2 characters is required.');
  if (query.length > 300) return fail('That search query is too long. Keep it under 300 characters.');

  const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 5;

  try {
    const hits = await searchBusinesses(query, limit);
    return json({
      ok: true,
      query,
      provider: status.provider,
      hits,
      version: SERVICE_VERSION,
    });
  } catch (thrown) {
    if (thrown instanceof ProviderNotConfigured) return fail(thrown.message, 400);
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return fail(`The search provider failed: ${message.slice(0, 300)}`, 502);
  }
});
