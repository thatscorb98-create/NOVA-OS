# Tool inventory — Phase 0, step 1

**Status: written 2026-12-01 for step 1; every capability below is now a registered
tool.** `supabase/functions/_shared/tools/core.ts` holds the six tools written for the
model (web_search, fetch_page, save_note, create_job, draft_email, send_email), and
`supabase/functions/_shared/tools/handler-tools.ts` wraps the worker's job handlers:
22 tools for the 25 kinds, because `memory.remember`, `echo.draft_email` and
`relay.send_email` are already reachable as `save_note`, `draft_email` and
`send_email`. `agentToolRegistry()` in `wiring.ts` registers all 30 — those 28 plus Phase 1's
`write_plan` scratchpad and `read_stored_output`, which re-fetches a tool result
too large to inline — so every kind is reachable through one registry and every
call is written to `tool_calls`. The loop that chooses among them is Phase 1.

This page records the capabilities that already exist so Phase 0 step 2 has something
real to wrap. It adds no tool and changes no behaviour.

Rollback point: tag [`v0.16.0-multiagent`](https://github.com/thatscorb98-create/NOVA-OS/releases/tag/v0.16.0-multiagent)
points at `acf8ae1`, the commit the published 0.16.0 (28) APK was built from.

Counts are from the code: `supabase/functions/_shared/jobs.ts` (25 job handlers),
`src/lib/model/tools.ts` (7 device-side model tools) and the 9 entry-point
functions under `supabase/functions/`.

## Cloud job handlers (25)

`Class` is the risk class the roadmap defines (read / write / external_send / spend) and
now drives the registry's approval gate: every `spend` and `external_send` kind is
approval-only, and so are `relay.create_payment_intent` and `relay.record_payment`,
which stay `write` but declare `requiresApproval` because recording money state is
the owner's decision, not the model's. `Idempotency` is what the code actually uses;
"not observed" means no key was found and it is not proven safe to retry.

| Kind | What it does | Class | Idempotency |
| --- | --- | --- | --- |
| `system.ping` | liveness check | read | not observed |
| `system.health_sweep` | recovery sweep for dead jobs | write | not observed |
| `atlas.discover` | find leads through the search provider | write (provider quota) | not observed |
| `atlas.research` | fetch the lead's site and store evidence and facts | write | `research:<leadId>` |
| `sterling.score` | deterministic lead scoring | write | not observed |
| `sterling.analyze` | model picks one catalogue service and a rationale | spend (model) | not observed |
| `echo.draft_email` | first-touch draft, template or model arm | spend (model) + write | `draft:<leadId>:<contact>`; model reserve `copy:<leadId>:<hash>` |
| `echo.draft_follow_up` | follow-up draft, same arm | spend (model) + write | `followup:<followUpId>` |
| `closer.draft_reply` | reply draft from an inbound message | spend (model) + write | `reply:<eventId>` |
| `closer.check_inbox` | poll AgentMail, attach matching replies | write (reads provider) | not observed |
| `relay.send_email` | send an approved message | external_send | not observed |
| `relay.auto_send` | send when auto-send is allowed | external_send | `auto:<messageId>` |
| `relay.send_checkout` | create a Stripe Checkout Session and email the link | external_send | not observed |
| `relay.create_payment_intent` | record the amount owed for an accepted quote | write (money state) | not observed |
| `relay.record_payment` | record a signature-verified payment | write (money state) | not observed |
| `forge.produce` | generate the deliverable files | write | `forge:<job>:v<n>` |
| `sentinel.verify_lead` | freshness and verification pass | write | `reverify:<leadId>:<day>` |
| `sentinel.qa` | QA the produced bytes | write | `sentinel:<job>:v<n>` |
| `relay.send_delivery` | send delivery links to the customer | external_send | not observed |
| `nova.orchestrate` | queue exactly one next action | write | not observed |
| `relay.plan_retention` | receipt, review and recurring drafts | spend (model) + write | not observed |
| `audit.run` | read-only dry-run audit | read | not observed |
| `rehearsal.run` | owner-started end-to-end rehearsal (`is_test` only) | write (test rows) | not observed |
| `ai.probe` | smallest gateway call that proves the path | spend (model) | `ai.probe:<jobId>` |
| `memory.remember` | write one company-memory row | write | not observed |

## Device-side model tools (7)

These run on the phone inside a chat; they are not callable from the cloud loop yet.

| Tool | What it does | Class |
| --- | --- | --- |
| `list_workspace` | read local projects and relevant memories | read |
| `save_memory` | write a memory entry | write |
| `web_search` | search through the owner's configured provider | read (external) |
| `request_leads` | arm discovery and queue search runs | write |
| `list_files` | list files attached to the conversation | read |
| `read_file` | read an attached text file | read |
| `recall_memory` | search the local memory ledger | read |

## Entry points (9)

`search`, `quote`, `delivery`, `payments`, `webhook`, `stripe-webhook`, `worker`,
`scheduler`, `health`. These are HTTP surfaces and the queue, not agent tools; the
registry should wrap capabilities, not expose raw endpoints to the model.

## What the inventory shows is missing

- **No browser or form tools.** Nothing can open a URL, read a page, click, fill or
  submit — that is Phase 2.
- **No run, step, tool_call or approval tables**, so nothing records a run the way
  Phase 0 step 3 requires. The existing `agent_jobs` and job log are the closest thing.
- **The registry is complete but no loop drives it yet.** All 25 kinds and the six
  core tools are registered, and every call through `registry.run()` writes one
  `tool_calls` row; nothing chooses a tool automatically until Phase 1. The `risk`
  column above now drives the registry's approval gate, so every `spend` and
  `external_send` row is approval-only.
- **Retry safety is partial.** Nine handlers set an idempotency key; sixteen do not,
  and several of those send email or touch money state.
- **Six personas, one queue.** The handler names (atlas, sterling, echo, closer, relay,
  forge, sentinel) are role labels over one worker; collapsing them into NOVA is
  Phase 1's migration, not a Phase 0 change.

## Evidence

- `supabase/functions/_shared/jobs.ts` — the 25 handlers and their names.
- `supabase/functions/_shared/handlers/*.ts` — the implementations.
- `supabase/functions/_shared/tools/` — the step 2 interface, registry and six tools.
- `src/lib/model/tools.ts` — the 7 device tools.
- `supabase/functions/{search,quote,delivery,payments,webhook,stripe-webhook,worker,scheduler,health}` — the entry points.
- Tag `v0.16.0-multiagent` → `acf8ae1`; published APK 0.16.0 (28), run `46543702025`.
