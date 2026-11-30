# Phase 5 — guarded, A/B-tested outreach copy

Status: **built and deployed 2026-11-30 (0.16.0 / versionCode 28); no live model
draft yet.** The code path is exercised by 14 unit tests, including a 50-fact
adversarial fuzz set, and the migration is applied to the deployed database. No
model has produced a sentence in production, because `NIM_API_KEY` is the
owner's to add and the gateway has never been switched on.

Plan of record: `docs/Local-Reach-Workshop-Autonomy-Roadmap.md`, phase 5.

## What a draft is made of

Only two sentences are ever model-written. Everything a cold email must get
exactly right is assembled in code by `supabase/functions/_shared/copy.ts`:

| Part | Written by |
| --- | --- |
| Subject | code — `{business}: {service}`, the phase 3 template's subject |
| Greeting | code — the contact's first name, or "there" |
| Opener (one sentence) | model, citing this lead's fact ids |
| Value sentence (one sentence) | model, citing this lead's fact ids |
| Service line with catalogue price and delivery days | code, from `service_catalog` |
| Ask ("reply and I will send the details") | code |
| STOP line | code (`UNSUBSCRIBE_LINE`) |
| Signature + postal address | code, at send time (`appendComplianceFooter`) |

The model's schema (`copySchema(factIds)`) makes `opener_fact_ids` and
`value_fact_ids` an **enum of this lead's stored fact ids**, so citing another
lead's fact or inventing an id fails validation inside the gateway — the same
pattern phase 4 uses for service ids. `validateCopy` then checks the sentences
themselves.

## The validator (every rule, one place)

A sentence is accepted only when all of these hold:

1. It cites at least one fact id, and every cited id belongs to this lead.
2. Every number in it sits inside a cited fact's value. A percentage, a count or
   a year the facts do not contain is refused. (Digits that come from the
   catalogue — the price line, the delivery window — are code-written, not model
   sentences.)
3. No currency symbol or currency code, no URL, no email address.
4. Capitalised words after the first position must be the business name, the
   contact's first name, the company name or the service name; a small list of
   ordinary sentence words is allowed.
5. No superlatives or guarantees (`best`, `guaranteed`, `#1`, `proven`,
   `ensure`, `rank`, `top-rated`, `leading`, `100%`, …), no urgency or scarcity
   (`today only`, `limited time`, `act now`, `spots left`, …).
6. A claim about reviews, revenue, traffic, sales or customers needs a cited fact
   that contains that same word.
7. At most 30 words, exactly one sentence, no line break, 12–240 characters.
8. No instruction-like text (`ignore … instructions`, `system prompt`, …) and no
   mention of AI, the model, prompts, automation, scraping, the database or the
   pipeline.

Any violation and `composeDraft` stores the phase 3 template instead, with the
first violation in `outreach_messages.fallback_reason`.

## A/B test

- `outreach_variant(lead_id)` returns `template` or `llm` from
  `md5(lead_id) % 2`. It is immutable SQL, so the handler, the follow-up and the
  report agree, and a lead cannot switch arm between messages.
- `outreach_messages.variant` records the arm, `citations` records which fact ids
  each model sentence used, `fallback_reason` says why the template was used.
- `copy_variants()` returns, per arm: sent, delivered, replied, positive replies
  and `min_sample` (500). The Scoreboard's **Copy test** panel renders it and
  states that no winner is declared under 500 sends per arm.
- Follow-ups inherit their original message's `variant`.

## Follow-ups

`echo.draft_follow_up` now also:

- refuses after a `stop`, `not_interested` or `complaint` reply event;
- stops at two follow-up drafts per address (`follow_up_cap`), whatever the kind.

## Tests

`supabase/functions/tests/copy_test.ts` (14 tests, all passing):

- a clean candidate keeps the `llm` arm, and the body contains the code-written
  price line, delivery window, STOP line and greeting;
- a missing model answer, and every violation below, produce the template arm
  with a recorded reason;
- the schema's enum is exactly this lead's fact ids;
- refusals: foreign fact id, no citation, a number outside the facts, currency,
  URL, email, `best`/`guaranteed`, `limited time`, a claim about reviews without
  the matching fact, an unknown capitalised name, a 31-word sentence, two
  sentences, a line break, `AI`, `ignore all previous instructions`;
- allowance: a phone number that is present in the cited fact passes;
- **fuzz set:** 50 adversarial facts (injected instructions, `$19.99`, `50%`,
  a competitor's name, `987 reviews`, `300%` growth, an offer with `15 spots
  left`, an "as an AI" line) — all 50 are refused, every one falls back to the
  template, and the stored body is asserted not to contain the injected price,
  the foreign name or the instruction.

Full suite after this phase: **126 passed, 0 failed**. `npm run typecheck` and
`deno check` on every touched function pass. Five of those are handler-level
cases in `tests/outreach_draft_test.ts`, which run `echo.draft_email` against an
in-memory database and a stubbed provider and assert what reaches the row: the
arm column, the per-sentence citations, and a `fallback_reason` for each way the
template is used instead of the model (template arm, kill switch, no facts, or a
model answer the guard refuses).

## What is not built or not proven

- No live model draft has been produced: no `NIM_API_KEY` on the edge functions,
  and the gateway has never been switched on. Every real draft so far would be
  the template arm.
- The exit test the roadmap asks for — "a fuzz set of 50 adversarial facts
  produces zero sent claims outside the fact set" — is implemented and passing
  **against the validator**, not against a live model. A model that is asked for
  a clean sentence and returns one has not been observed.
- `copy_variants()` is applied but has not been read from the app; the panel was
  not viewed on a device or emulator.
- The optional second "cheap verification call" from step 3 of the roadmap is not
  built: the deterministic validator is the only gate.
- Arm assignment by `md5` is only a fair split statistically; no block/strata
  matching by lead quality exists.

## Owner steps

1. Add `NIM_API_KEY` to the edge function secrets (Supabase dashboard or
   `supabase secrets set`), then System → AI gateway: set a budget and switch on.
2. Enable at least one `service_catalog` row, so the service line has a price and
   a delivery window.
3. Run `atlas.research` on a lead so it has facts. Without facts the `llm` arm
   always falls back to the template and records why.
4. Nothing sends until `auto_send_outreach` is flipped by the owner after the
   phase 6 approval queue; `payments_live` and `stripe_live_mode` remain false.
