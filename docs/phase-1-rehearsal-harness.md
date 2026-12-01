# Phase 1 (autonomy roadmap) — end-to-end rehearsal harness

Roadmap: [`Local-Reach-Workshop-Autonomy-Roadmap.md`](Local-Reach-Workshop-Autonomy-Roadmap.md),
phase 1. Feature roadmap stays
[`NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md`](NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md).

## What a rehearsal is

One owner-started run that walks the real chain instead of a mock:

lead → research → verify → draft → **send to both seed inboxes** → **inbox placement** →
**reply** → inbox poll → reply draft → quote → Stripe **test** checkout → **verified payment** →
production → QA → delivery.

It is recorded on `audit_runs` with `kind = 'rehearsal'` and `dry_run = false`. The phase 9
audit is untouched: `kind = 'dry_run'` rows still require `dry_run = true`, and the constraint is
now `dry_run = (kind = 'dry_run')`, so neither can masquerade as the other.

## How it runs

`rehearsal.run` executes **one stage per job**. Each stage records its own result, then queues the
next one with the key `rehearsal:<runId>:<stage>`. That means:

- a retry re-runs only the failed stage;
- a run can stop for a human and be resumed later without replaying email;
- no single invocation has to hold the whole chain inside a worker timeout.

The stages that cannot be automated stop with status `waiting`:

| Stage | Why it waits |
| --- | --- |
| `placement` | Only the owner can open the seed mailboxes and say inbox / spam / missing |
| `reply` | The reply must come from the seed inbox, by hand |
| `quote` / `checkout` / `payment` / `production` / `qa` / `delivery` | These read real rows; until the owner sends the offer and pays a Stripe **test** card, the rows do not exist |

## What is enforced, not just reported

- **No fabricated stage.** `research`, `verify`, `draft`, `send` call the real handlers
  (`atlas.research`, `sentinel.verify_lead`, `echo.draft_email`, `relay.send_email`) and a pass is
  the handler's own result. The later stages pass only when the row exists.
- **`missing` placement is a failure.** Inbox and spam both count as delivered; a message the owner
  cannot find fails the run.
- **`blocked` is never a pass.** With `payments_live` off the checkout stage records `blocked` and
  names the flag. `stripe_live_mode = true` is an immediate failure: a rehearsal must never touch
  live money.
- **Owner-only gates stay owner-only.** The database refuses placement before something was sent,
  refuses a second concurrent rehearsal, and refuses to start without the compliance footer
  (sender name + postal address).
- **Seeds are `is_test`.** `start_rehearsal_run` creates two `is_test` leads and two seed contacts.
  Phase 0's metrics keep excluding them.

## Setup

1. Company → **Compliance footer**: sender name and postal address (required to start).
2. Providers: AgentMail configured, account verified, `email_enabled` on — the sends are real mail
   to your own inboxes.
3. System → **Run a rehearsal**: owner-controlled domain, Gmail seed, Outlook seed.
4. After both sends: record placement for each provider, then **Continue rehearsal**.
5. Reply from each seed inbox, then continue. The `inbox` stage performs the one live
   `closer.check_inbox` call the roadmap asks for and records its result.
6. Send yourself an offer, accept it, pay with a Stripe **test** card; continue after each step.

## Exit test (not yet run)

Every stage passes on both seed providers, then the owner does one small **live** payment to
themselves and refunds it by hand to prove the live webhook. Until that is done the phase is
**built, not proven** — `payments_live`, `stripe_live_mode` and `auto_send_outreach` stay off and
nothing in this phase flips them.

## What is not built

- No automated mailbox reading: placement is the owner's report, by design.
- No scheduled rehearsal; it is owner-started only.
- The rehearsal does not create a quote, an offer, a checkout or a payment by itself. Those are the
  real owner actions, and the harness only verifies their rows.
- The rehearsal screen ships in the 0.14.0 (26) APK; no rehearsal run has been
executed against it yet.

## Evidence

- Migration: `supabase/migrations/20261130140000_phase1_rehearsal.sql`
- Runner: `supabase/functions/_shared/handlers/rehearsal.ts` (registered as `rehearsal.run`)
- Tests: `supabase/functions/tests/rehearsal_test.ts`
- Screen: `src/app/rehearsal.tsx`, entered from System → Cloud → **Run a rehearsal**
