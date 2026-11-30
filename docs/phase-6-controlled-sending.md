# Phase 6 — Controlled live sending

Autonomy roadmap phase 6. This page records what is built, what the tests assert,
what the owner has to do, and what is still unproven.

Status: **built and tested locally 2026-11-30; not applied to the deployed
database, and no email has been sent live.** The exit test (20 owner-approved live
sends with placement and bounces on the Scoreboard) needs a warmed sending domain
and the owner's approval, so it has not run.

## What the roadmap asks for

1. Keep `auto_send_outreach` off; the first 20 drafts go through the owner
   approval queue, with fact citations next to each sentence.
2. Ramp `daily_email_cap` 5 → 10 → 20, advancing only after 3 clean days (bounce
   under 2%, zero complaints), regressing automatically on a breaker trip.
3. The owner enables `auto_send_outreach` only after 50 approved sends, zero
   validator overrides and a clean breaker record.

## The ramp is derived, not stored

`email_send_allowance` used to answer "may this owner send now?" from
`daily_email_cap` alone. Phase 6 adds a second, lower ceiling that grows with the
account's own history. There is no ramp table, no timer and no scheduler job: the
step is a pure function of rows that already exist, so it cannot drift, advance
twice, or need recovery after a crash.

| Step | When |
| --- | --- |
| 5/day | fewer than 3 clean days |
| 10/day | 3 clean days |
| 20/day | 6 clean days (three per step) |

A **clean day** is a UTC day, ending yesterday, with

- at least one real (`is_test = false`) send,
- zero spam complaints, and
- a bounce rate under 2% for that day.

Days with no sends are **skipped**: an idle weekend neither advances the ramp nor
resets it. Today is never judged — it is still in progress.

A trip of the phase 0 breaker (any complaint in 30 days, or over 3% bounces with
10+ sends) forces the step back to 5 immediately, before the day it happened on
has been judged. That is the roadmap's "regress automatically on breaker trips":
once the window clears, the account has to earn its way back through clean days.

## Enforcing it

- **`business_settings.email_ramp_enabled`** (additive, default `false`) opts in.
  With it off, `dailyCap` is exactly the number the owner typed and `ramp` is
  `null` — nothing about the previous behaviour changes.
- With it on, `email_send_allowance` reports `dailyCap =
  least(daily_email_cap, step)`, plus `dailyCapSetting` (the owner's number) and a
  `ramp` block. The ramp can only **lower** a cap.
- `relay.send_email` now takes its `dailyCap` from that same function instead of
  reading `business_settings` directly, so the panel and the send gate cannot
  disagree.
- **The arm guard.** A `before insert or update` trigger on `business_settings`
  refuses `auto_send_outreach = true` until `email_ramp_evidence()` says
  `autoSendReady`: 50 approved sends, no override, a clean breaker and 3 clean
  days. The error names what is missing and the app shows it. Disarming is never
  blocked, and an already-armed row can be updated without re-checking.
- An **override** is a model-arm draft that was approved with no citations —
  something the phase 5 guard never produces, so the count is a data check rather
  than a constant `0`.
- The app's quick-start (`armPipeline`) no longer sets `auto_send_outreach`; it
  arms discovery, email, production and the mode, and the message says auto-send
  is waiting on the guard.

## Citations in the approval queue

The roadmap's first item is that the owner sees the evidence while approving.
`loadOutreachMessages` now returns `variant`, `citations` and `fallback_reason`,
and an expanded draft lists, under "OPENER CITED FROM" and "VALUE CITED FROM", each
cited fact's kind and text (`loadDraftFacts` reads `lead_facts`, owner-scoped by
RLS). When the model's copy was refused, the card shows "TEMPLATE COPY · <reason>".
A failed fact read leaves the body readable and says the citations are not loaded;
it never blocks approval.

## Functions and columns

| Object | What it does |
| --- | --- |
| `email_ramp_evidence(uuid)` | The numbers: approved sends, overrides, clean streak, step, breaker state, `autoSendReady`, `missing[]`. Internal (service role). |
| `email_ramp_state(uuid)` | Owner-facing wrapper: the evidence plus `enabled`, `dailyCapSetting`, `effectiveDailyCap`. |
| `email_send_allowance(uuid)` | Redefined: effective `dailyCap` + `ramp` block; `allowed`/`reason` unchanged. |
| `guard_auto_send_outreach()` | The trigger function behind `business_settings_guard_auto_send`. |
| `business_settings.email_ramp_enabled` | Opt-in switch, default false. |

## Tests

`supabase/tests/local/run_all.mjs` — the migration suite applies every migration
to a throwaway PostgreSQL and now runs **147 assertions, 0 failed** (132 before
this phase). The new ones:

- the ramp off leaves the cap exactly as typed (`ramp: null`);
- a cold ramp starts at 5/day and lists what auto-send still needs;
- three clean days → 10/day; six → 20/day;
- a complaint today trips the breaker and drops the step to 5 immediately, and
  blocks sends;
- a 2%+ bounce day resets the streak;
- test sends never count as approved sends and never move the streak;
- auto-send is refused before 50 approved sends (the error names the gate);
- 50 approved sends + six clean days → arming succeeds;
- an uncited `llm` draft counts as an override and puts the guard back up;
- a ramp at 20/day never raises a cap of 4.

The paused-audit end-to-end harness still passes (11/11). `deno test` is **126
passed, 0 failed**; `deno check supabase/functions` and `npm run typecheck` are
clean.

## Setup

1. Apply the migration (deploy workflow or `supabase db push`).
2. Optional: Providers → **Controlled sending ramp** → *Ramp on*. With no history
   that caps sending at 5 a day.
3. Approve drafts by hand. Each clean day raises the step; a deliverability trip
   drops it back to 5.
4. Auto-send unlocks by itself once the guard is satisfied; the panel shows what is
   still missing until then.

## Not built, not proven

- **No live send.** Nothing has been sent by this phase; the exit test is the
  owner's. The ramp's clean-day arithmetic is proven against seeded rows, not
  against real provider events.
- **Not deployed.** The migration has been applied only to the local throwaway
  Postgres. Until it is deployed, the deployed project still rotates nothing and
  still has no guard.
- **No APK.** The two screens changed (`Outreach`, `Providers`) were typechecked,
  not built or looked at on a device; `app.json` `versionCode` is unchanged.
- **Placement and bounce columns** on the Scoreboard are unchanged; this phase
  records nothing new there.
- Phase 7 (reply handling) is untouched; replies still route through the existing
  deterministic intent rules.
