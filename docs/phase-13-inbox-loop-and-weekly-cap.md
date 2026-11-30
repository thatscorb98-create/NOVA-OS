# Phase 13 — Reply inbox polling and the weekly send limit

## What this phase added, and what it deliberately did not rebuild

Phases 1–12 already contain the commercial loop: discovery, verification,
research, scoring, drafts, SENTINEL review, gated sending through AgentMail,
reply webhooks, quotes, Stripe checkout with signature-verified payments,
FORGE production, SENTINEL QA, delivery links and the scheduler that queues one
gated company cycle per tick. This phase closes two concrete holes in it.

### 1. `closer.check_inbox` — the reply loop no longer depends on the webhook

`POST /webhook` records a reply through `record_email_event`, which derives the
intent (unsubscribe / not interested / question), suppresses opt-outs, marks the
message replied and moves the deal stage. That path stays the primary one.

The gap: if the AgentMail webhook is not configured, or the provider drops an
event, a real reply sat unseen. The new job reads the inbox with
`GET /v0/inboxes/{inbox_id}/messages` and records replies through the **same**
`record_email_event` function, so intent, suppression and deal movement are
identical to the webhook path. There is no second reply pipeline.

Rules the job enforces:

- It only attaches a reply to one of our sends through `in_reply_to` →
  `outreach_messages.provider_message_id`. A reply with no parent id is counted
  as unmatched and **nothing is recorded** — never guessed from the sender.
- Our own outbound copies are filtered out by the sender address.
- Before writing, it looks for a recorded event carrying the same provider
  message id, so a webhook delivery and a poll cannot double-record a reply.
- It never sends email. It only reads and records.
- One bad message does not fail the job; failures are collected and logged.

Cadence: the scheduler queues the job on a ten-minute bucket per owner while the
company is not paused. The app can queue the same job from Providers → Outbound
limits and inbox; the ten-minute idempotency key means repeated taps are one job.

### 2. `weekly_email_cap` — a second hard limit

Only a daily cap existed. A paused-then-resumed company could send a full day's
batch twice inside an hour. `business_settings.weekly_email_cap` (default 100,
0–5000) is a rolling seven-day limit checked by the same send gate as the daily
cap, in `relay.send_email` — which `relay.auto_send` calls — so both the manual
send and the loop's own send are covered.

`public.email_send_allowance(p_owner_id)` is the single reader: it returns both
caps, both counts, both remainders, `allowed` and the blocking reason. The send
handler passes its weekly numbers into `sendBlockedReason`, and the app's
Providers panel renders the same function's answer, so the phone can never show
room that the gate would refuse. The function is service-role *or* the owner
only.

## Checks run

```
deno check  supabase/functions/_shared/handlers/inbox.ts \
            supabase/functions/_shared/handlers/outreach.ts \
            supabase/functions/_shared/jobs.ts \
            supabase/functions/scheduler/index.ts \
            supabase/functions/_shared/compliance.ts \
            supabase/functions/_shared/providers/agentmail.ts
deno test   supabase/functions/tests/          # 16 passed
npx tsc --noEmit                               # clean
npx expo export --platform android             # succeeds
```

`supabase/functions/tests/inbox_test.ts` (5 tests) asserts the rules above on the
pure helpers: address parsing, candidate spellings for a provider id, our own
copies filtered, an orphan message ignored, a real reply kept.

## Setup

Nothing new is required for the inbox poll beyond what sending already needs:

| Secret | Where | Purpose |
| --- | --- | --- |
| `AGENTMAIL_API_KEY` | Supabase → Edge Functions → Secrets | send **and** read the inbox |
| `WORKER_SECRET` | Supabase secret + GitHub secret | scheduler and worker auth |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Supabase secrets | checkout and verified payments |

The owner starts the loop once: Providers → generate `WORKER_SECRET` → paste it
into Supabase secrets and GitHub secrets → run the deploy workflow → run the
autopilot workflow once. After that the scheduler continues with the phone
closed. The kill switch is unchanged: **pause the company** (Providers) stops
autonomous work, and switching email off blocks every send while leaving
discovery and production alone.

## Not built / not verified

- The inbox read was implemented against AgentMail's documented
  `GET /v0/inboxes/{inbox_id}/messages` contract. It has **not** been called
  against a live inbox in this workspace (no `AGENTMAIL_API_KEY` here).
- No live reply was recorded end-to-end; the rules are unit-tested and the write
  path is the same function the webhook already uses.
- The weekly cap is enforced in code and unit-covered by the gate's type, but no
  migration test against a real Postgres ran here (no local Postgres in this
  workspace); it is applied by the deploy workflow.
- Pagination beyond the first 25 messages is not used; a very busy inbox would
  need `page_token` handling.
