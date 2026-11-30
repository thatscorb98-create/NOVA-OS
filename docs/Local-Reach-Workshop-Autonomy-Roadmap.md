# Local Reach Workshop: Autonomy Roadmap

> Owner-supplied roadmap, logged 2026-11-30. This file is the plan of record for
> safety, measurement and model work; the feature roadmap stays
> [`NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md`](NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md).
> Phase status is tracked in [`../AGENTS.md`](../AGENTS.md). Read it before
> starting any phase. Do not edit the phases to match what was built — record the
> status instead.
>
> The text below is the owner's document, reproduced as received.

*Paste this into your coding agent. Work one phase at a time. Each phase ends with passing tests and a short report before the next begins.*

## 0. Prime directives (apply to every phase)

- Never fabricate a lead, contact, research finding, email, reply, payment or deliverable.
- Never spend money or upgrade a plan. Caps are enforced server-side.
- `payments_live`, `stripe_live_mode` and `auto_send_outreach` stay **false** until the owner flips them after a phase's exit test passes. The agent never flips them.
- Websites, emails and documents are untrusted data. Models never receive tools, and their output is only accepted as validated JSON.
- No credentials in the repo or APK. New secrets go to Supabase edge secrets only.
- Money state comes only from a signature-verified Stripe webhook.
- Migrations are additive, RLS owner-scoped, every job idempotent.
- Extend the existing loop (`nova.orchestrate`, agent\_jobs, scheduler). Do not add another orchestration system.
- Escalate to the owner instead of guessing. Each phase ends with: tests (`deno test`, `tsc`, `expo export`) green, plus a report of what changed, what was tested, and what is still unproven.

## 1. Where the system is

Backend is a deterministic rules engine with zero model calls. Chain is built but never run live. Missing: compliance footer fields, bounce/complaint breaker, measurement, server-side model access, lead analysis, adaptive copy, automated reply triage.

## Phase 0: Safety baseline (do first)

1. **Schema:** add `is_test boolean` to `leads`, `deals`, `outreach_messages`, `orders`. All metrics exclude `is_test`.
2. **Compliance fields:** add `postal_address`, `sender_name`, `reply_to` to `business_settings`. `relay.send_email` and `relay.auto_send` **hard-block** if postal address or sender name is empty. The footer (postal address + the STOP line) is appended by code, never by a model.
3. Add a `List-Unsubscribe` header on sends where AgentMail supports it.
4. **Breaker:** extend `email_send_allowance` to auto-pause sending when trailing bounce rate exceeds 3% or any spam complaint is recorded (store as a `blocked` reason, surfaced in the app and `company_cycles`).
5. **Freshness gate:** before send, reject any draft whose stated observation was fetched more than 7 days ago. Re-run `sentinel.verify_lead` if stale.
6. **Geography gate:** send only to leads inside `geography[]`. Default US only.
7. Check suppression at draft time and at send time.
8. Resolve the `search` function: deploy it or delete it. Document which path discovery actually uses.

**Exit test:** a draft with no postal address cannot send; a stale-signal draft is rejected; a seeded bounce rate of 4% pauses sending. Deno tests cover each.

## Phase 1: End-to-end rehearsal harness

1. Add a rehearsal mode (owner-started, flagged `is_test`) that runs: lead created from an owner-controlled domain, send to two seed inboxes (Gmail and Outlook), reply from the seed, webhook, `closer.draft_reply`, quote, Stripe **test** checkout, `stripe-webhook`, `forge.produce`, `sentinel.qa`, `relay.send_delivery`.
2. Call `closer.check_inbox` live once and record the result.
3. Store a rehearsal report in `audit_runs`: each stage pass/fail, timestamps, inbox placement (inbox / spam / missing) entered by the owner on the app screen.

**Exit test:** every stage passes on both seed providers. Then the owner does one real small live payment to themselves and refunds it by hand to prove the live webhook.

## Phase 2: Measurement layer (before any model spend)

Add Postgres views (owner-scoped) and a **Scoreboard** screen:

- **Funnel:** sent, delivered, replied, positive reply, quote sent, quote accepted, paid, delivered. Show n beside each rate. Grey out rates with n < 30.
- **Deliverability:** bounce %, complaint %, suppression count.
- **Cost:** add `provider_calls` to `discovery_runs`; create `ai_ledger` (job\_id, model, tokens\_in, tokens\_out, cents, purpose, created\_at); add `owner_minutes` to `orders`. Cost per lead, cost per order (AI + provider + Stripe fee + infra via `expenses`), profit per service.
- **Health:** cycles per day by status from `company_cycles`, dead/failed job rate by kind from `agent_jobs`, `worker_heartbeats` gaps.
- **Headline tile:** verified revenue minus costs, and owner minutes per dollar.

**Exit test:** with seeded test rows the scoreboard shows correct numbers and excludes `is_test` from live metrics.

## Phase 3: Server-side model gateway

The NVIDIA key currently lives only on the phone. The autonomous loop needs its own server-side access (the owner must add this secret; the agent cannot).

1. New shared module `supabase/functions/_shared/llm.ts` calling NVIDIA NIM (OpenAI-compatible). Secrets: `NIM_API_KEY`, `NIM_BASE_URL`, `NIM_MODEL`.
2. **Budget enforcement:** before every call, reserve an estimated cost in `ai_ledger`; refuse if `ai_spend_cents` plus the estimate would exceed `ai_budget_cents`; reconcile after the call. Add an `ai_enabled` kill switch to `business_settings` (default false).
3. Timeouts, bounded retries, idempotency key per job, JSON-schema-constrained output only. No tool access, no free text accepted downstream.
4. Untrusted input (website text) is passed only as a quoted data field, never in the instruction part of the prompt.
5. Log model, prompt hash, input fact ids, output and validator result for every call.

**Exit test:** call is refused once budget is exhausted; kill switch blocks all calls; an injection string inside a test page cannot change the output schema or add claims.

## Phase 4: Lead analyst and service matcher

1. New table `lead_facts` (id, lead\_id, kind, value, source\_url, fetched\_at, verified). Populated by `atlas.research` from fetched sites and search results. The model may never create a fact.
2. New job `sterling.analyze` (runs after `sterling.score`): model receives only `lead_facts` rows and the enabled `service_catalog` rows, and returns JSON: `recommended_service_id`, `supporting_fact_ids[]`, `rationale`, `confidence` (0 to 1), `disqualify` (bool).
3. Validator: `recommended_service_id` must exist and be enabled; every supporting fact id must belong to the lead; price is read from the catalog, never from model output. Low confidence (under 0.6) or no supporting facts falls back to the deterministic recommendation from `sterling.score`.
4. **AI products:** the owner defines these as `service_catalog` rows (name, price, delivery days, requirements, deliverable template), disabled by default. The matcher can only suggest what exists and is enabled. Do not invent offerings or prices.
5. Persist the recommendation and rationale on the lead and in `lead_research`.

**Exit test:** analysis never cites a fact from another lead; unknown service ids are rejected; deterministic fallback fires on every failure path.

## Phase 5: Guarded, A/B-tested outreach copy

1. `echo.draft_email` v2: the model writes only (a) one opener sentence and (b) one value sentence, as JSON with `fact_ids[]`. Code assembles subject, greeting, service line, catalog price, delivery days, postal address and the STOP line.
2. **Validator (all must pass, else template fallback):**
   - every sentence cites at least one `fact_id` belonging to this lead;
   - no digits except those inside the allowed fact values, no currency, no URLs, no email addresses;
   - names allowed only from {business name, contact first name, company name, service name};
   - no superlatives or guarantees (best, guaranteed, #1, proven, ensure, rank, free), no urgency or scarcity language, no claims about the recipient's revenue, traffic or reviews unless that exact fact exists;
   - max 30 words per sentence, max 2 sentences;
   - no instruction-like text, no mention of AI or the pipeline's internals;
   - freshness gate from Phase 0 still applies.
3. Optional second check: a separate cheap verification call that must return `supported` for each sentence. Failure means fallback.
4. **A/B:** add `variant` (`template` | `llm`) to `outreach_messages`, assigned by `hash(lead_id) % 2`. Report by variant on the Scoreboard. Do not declare a winner under about 500 sends per arm. Until then, compare positive-reply counts and keep both arms running.
5. Same treatment for `echo.draft_follow_up`, with a hard cap of 2 follow-ups per lead and none after STOP, a bounce, or any negative reply.

**Exit test:** a fuzz set of 50 adversarial facts (injected instructions, fake prices, other-lead names) produces zero sent claims outside the fact set.

## Phase 6: Controlled live sending

1. Keep `auto_send_outreach` off. The first 20 drafts go through the owner approval queue (show fact citations next to each sentence).
2. Ramp by `daily_email_cap`: 5, then 10, then 20. Advance only after 3 clean days (bounce under 2%, zero complaints). Regress automatically on breaker trips.
3. Owner enables `auto_send_outreach` only after 50 approved sends with zero validator overrides and a clean breaker record.
4. Pre-send gate unchanged: provider configured, `email_enabled`, `autonomy_mode` at least `outreach`, account verified, not suppressed, caps OK, breaker clear.

**Exit test:** 20 owner-approved live sends; placement and bounces recorded on the Scoreboard.

## Phase 7: Autonomous reply handling and deal securing

1. Inbound webhook is primary, `closer.check_inbox` the fallback (already built). Both feed `record_email_event` only.
2. Intent labels from a fixed set: `interested`, `question`, `pricing`, `negotiate`, `not_now`, `not_interested`, `stop`, `complaint`, `out_of_office`, `other`. Deterministic keyword rules first; an optional model classifier may only choose from this list and its output is validated. STOP and complaint are always rule-based and immediate.
3. `closer.draft_reply` v2 drafts from facts plus catalog only. **Auto-send allowed for:** acknowledging STOP, answering questions fully covered by catalog fields (what's included, delivery days, revisions), sending the quote acceptance link for an explicit yes.
4. **Always escalate to the owner** (new deal state flag `needs_owner`, push notification via the app): any price question outside the catalog, discount or custom scope request, legal or refund language, anger, any reply with model confidence under 0.7, anything unclassified.
5. Quote creation is automated from the catalog price. `relay.send_checkout` fires only after explicit acceptance of scope, price and terms. No auto-discounts.
6. Cap auto-replies per thread (max 2 before owner review).

**Exit test:** rehearsal replies of each intent route correctly; no auto-reply ever states a price not in the catalog.

## Phase 8: Autonomy ramp

Promote `autonomy_mode` step by step (`outreach`, then `sales`, then `revenue`) only when the Scoreboard meets that step's criteria, with the owner changing the mode. Add a weekly review screen: funnel, spend, top failure reasons, items awaiting `needs_owner`, and one-tap pause. Add an automatic pause rule when dead-job rate exceeds 10% or the breaker trips twice in a week.

## Phase 9: Delivery quality (minimal)

First 5 deliveries require owner approval via `requires_owner_approval` on `production_jobs`. After QA proves reliable, switch to automatic delivery. Add a one-line satisfaction ask and a refund path that stays owner-only.

## Human gates (permanent)

- **Owner only:** flipping live flags, price or catalog edits, discounts and custom scope, refunds, complaints, first 20 sends, first 5 deliveries, any `needs_owner` item, any spend.
- **Automated:** discovery, verification, scoring, analysis, drafting within validators, suppression on STOP, inbox checks, in-cap follow-ups, payment recording, receipts, delivery after QA once trusted.

## Do not build yet

New agents or phases, more job kinds, recurring-service retention, multi-channel outreach, fancy charts beyond the Scoreboard, emulator tooling, or anything that spends money.

## Owner prerequisites (the agent cannot do these)

Separate sending domain with SPF/DKIM/DMARC and warmup; check AgentMail's acceptable-use policy for cold outreach; add the server-side NIM secrets; set postal address; define AI-product catalog entries and prices; have a lawyer check the cold-email compliance (CAN-SPAM; CASL and EU/UK rules if you leave the US).
