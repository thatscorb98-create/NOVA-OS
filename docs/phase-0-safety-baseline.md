# Autonomy phase 0 — Safety baseline

Migrated by `supabase/migrations/20261130120000_phase0_safety_baseline.sql`.
Roadmap: [`Local-Reach-Workshop-Autonomy-Roadmap.md`](Local-Reach-Workshop-Autonomy-Roadmap.md), phase 0.

The goal of this phase is narrow: make the existing send path refuse to send
anything unlawful or unsafe before the owner ever turns live sending on. It adds
no new agent, no new job kind, no model call and no spend.

## What the send gate now enforces

Every one of these is checked in `relay.send_email` and `relay.auto_send` (which
delegates to it) immediately before the provider call, and again at draft time
where it applies. Refusals are plain sentences, thrown as job errors and written
to `agent_events`.

| Check | Rule | Where |
| --- | --- | --- |
| Provider | `AGENTMAIL_API_KEY` present | existing |
| Email switch | `email_enabled` true | existing |
| Company mode | `outreach` or higher | existing |
| Sending account | enabled and verified | existing |
| Suppression | address not on the suppression list | existing, at draft **and** send |
| **Sender name** | `business_settings.sender_name` non-empty | new (0) |
| **Postal address** | `business_settings.postal_address` non-empty | new (0) |
| **Deliverability breaker** | no complaint in 30 days; bounce rate ≤ 3% once 10 sends are in the window | new (0) |
| **Geography** | first-touch lead's `location` matches `geography[]`, or a US address when no areas are set | new (0) |
| **Freshness** | first-touch evidence captured within 7 days | new (0) |
| Daily cap | `sentToday < daily_email_cap` | existing |
| Weekly cap | `sentThisWeek < weekly_email_cap` | existing |

Replies and follow-ups are exempt from the geography and freshness checks: the
customer wrote to us, and the message is not a new claim about their website.
They still carry the footer, the unsubscribe header and every other gate.

## The footer is code, not copy

`appendComplianceFooter` runs at send time and appends, in this order and only
once:

1. the STOP line (`UNSUBSCRIBE_LINE`), when the body does not already carry it;
2. the sender name and the postal address, from the owner's settings.

A draft never contains the address, and no model is ever asked to write it.
`complianceFooter` returns `null` rather than a partial footer, and the gate has
already refused in that case, so a half footer cannot leave the building.

## List-Unsubscribe

When `email_accounts.reply_to` (or `business_settings.reply_to`) is a real
address, the provider call carries:

```
List-Unsubscribe: <mailto:owner@example.com?subject=unsubscribe>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

`sendEmail` in `providers/agentmail.ts` passes a `headers` object to AgentMail's
send endpoint. **Unproven:** AgentMail's live API has not been called with these
headers from this workspace, so whether the provider accepts them (rather than
rejecting the send) is untested. The design is fail-closed: a rejected header
fails the send visibly instead of silently dropping it.

## Deliverability breaker

`email_send_allowance` computes, over the trailing 30 days and excluding
`is_test` rows:

- **sends** — messages in `sent`, `replied`, `bounced`;
- **bounces** — `email_events.kind = 'bounced'`;
- **complaints** — `email_events.kind = 'complained'`.

It trips when any complaint is recorded, or when the bounce rate exceeds 3% and
at least 10 sends are in the window. The 10-send floor keeps a brand-new account
from being paused by one bounce in three sends; a seeded 4% over 100 sends trips.

When the gate refuses on the breaker, the worker:

1. upserts the reason into `email_breaker` (`record_email_breaker`);
2. writes one `company_cycles` row per UTC day with `status = 'blocked'` and
   `decision = 'relay.breaker'`.

The app shows the same numbers in Providers → **Outbound limits and inbox**
(read from the same function) and the reason in the allowance line. When the
computed state clears, the next successful send removes the `email_breaker` row.

## Geography

Cold email goes only to a lead whose `location` matches the owner's
`business_settings.geography`. With no areas configured the default is the
United States: `united states`, `usa`, the whole-word token `us`, or any US
state name or two-letter code. Matching is case- and punctuation-insensitive and
whole-word for short codes, so `us` does not match `Russia`.

Known limitation: with no areas set, a place name that contains a US state name
(`Washington, Tyne and Wear`) reads as US. Setting areas explicitly removes the
ambiguity.

## Freshness

A first-touch draft (`idempotency_key` starting `draft:`) may only be sent while
the newest evidence is at most 7 days old. Evidence is the latest of:

- `lead_research.captured_at`;
- `leads.verification.checked_at`;
- `leads.last_researched_at`.

A stale draft is **not** sent and is **not** discarded: the message stays
`approved`, the refusal names the age, and `sentinel.verify_lead` is queued once
per lead per day (`reverify:<leadId>:<date>`) to refresh the evidence.

## `is_test`

`is_test boolean not null default false` on `leads`, `deals`,
`outreach_messages` and `orders`.

- Drafts copy the flag from their lead (first touch) or from the original
  message (follow-up and reply), so a rehearsal thread stays test-only end to end.
- `nova_conversion_metrics` filters `is_test` from every count and sum.
- `email_send_allowance` excludes test sends and test-linked events from the
  breaker, so a rehearsal cannot pause real sending.
- Deals are not automatically flagged in this phase because nothing creates a
  test deal yet; the rehearsal harness (phase 1) sets both sides.

## The `search` function

Resolved by documenting it, not deleting it:

- **Discovery does not use the edge function.** `atlas.discover` calls
  `_shared/providers/search.ts` directly (Tavily or Brave, chosen by
  `SEARCH_PROVIDER`), inside the worker.
- **The app does use it.** `src/store/agent-runtime.tsx` invokes `search` for the
  chat's live web search, so it must be deployed. `supabase-deploy.yml`
  discovers every function directory, so it is deployed like the rest.

## Tests

```bash
deno test supabase/functions/tests/phase0_safety_test.ts   # 18 pass
```

`supabase/functions/tests/phase0_safety_test.ts` asserts each rule as a pure
function, including the roadmap's exit test:

- a draft with no postal address cannot send;
- a stale-signal draft is rejected;
- a seeded bounce rate of 4% pauses sending.

The SQL implements the same breaker rule for the app; there is no live Postgres
in this workspace, so the migration was applied by the deploy workflow rather
than against a local database.

## What the owner must do before any live send

1. Company → **Compliance footer**: set the sender name and a real postal
   address. Until both are saved, every cold email is blocked.
2. Set the reply-to address (optional, but it is the unsubscribe target).
3. Set **Areas** on the discovery panel if you will contact anyone outside the
   US.
4. Nothing else. `email_enabled`, `auto_send_outreach`, `payments_live` and
   `stripe_live_mode` stay off; the agent never flips them.

## Not built in this phase

- No release valve for the breaker beyond its 30-day window; the owner cannot
  clear a complaint trip from the app.
- No per-area allow-list beyond string matching (no country codes table).
- The footer does not include a company registration number or VAT id; add them
  if you sell where they are required.
- List-Unsubscribe has not been exercised against the live provider.
