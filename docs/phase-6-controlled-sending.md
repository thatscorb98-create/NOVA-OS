# Phase 6 — Controlled live sending

Autonomy roadmap phase 6. This page records what is built, what the tests assert,
what the owner has to do, and what is still unproven.

Status: **built 2026-11-30, applied to the deployed database the same day, and no
email has been sent live.** The deploy verifier ran the migration's checks against
the deployed project, including the arm guard against the live owner row. It now
also fails the run while that row is armed, so an armed live row cannot pass. The
exit test (20 owner-approved live sends with placement and bounces on the
Scoreboard) needs a warmed sending domain and the owner's approval, so it has not
run.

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

## Deployed and verified

The migration is applied to the deployed database. Runs of `supabase-deploy.yml`
(`main`, input `target_branch: nova/phase1-2`) prove it:

- run `46474992193` applied the migration and passed every check, with the guard
test showing the owner's row already armed;
- run `46480339718` (commit `49509d6`) reported the remote database up to date and
re-ran the same checks, including the ramp-on arm attempt below.

From run `46480339718`'s log:

- migrations `20261130120000`, `20261130140000`, `20261130150000` and
  `20261130200000` are recorded as applied;
- `scoreboard()` and the four rehearsal functions exist, `ai_ledger` and
  `audit_runs` exist, and the phase 1 and phase 2 columns are present;
- `email_ramp_evidence`, `email_ramp_state` and `email_send_allowance` exist and
  return `jsonb`; `business_settings.email_ramp_enabled` defaults to `false`; the
  `business_settings_guard_auto_send` trigger is enabled;
- `email_ramp_evidence()` for the owner returned `{"step": 5, "cleanDays": 0,
  "approvedSends": 0, "autoSendReady": false, "breakerClear": true, "missing":
  ["50 more approved sends", "3 more clean day(s)"]}`;
- `auto_send_outreach` was `t` before the guard test, so the test ran against an
  armed row;
- arming was refused — `ERROR: Auto-send stays off until the controlled-sending
  gate is met. …` from `guard_auto_send_outreach() line 22 at RAISE` — and the
  transaction rolled back;
- with `email_ramp_enabled = true` set in the same transaction (the attempt ran
  with `email_ramp_enabled=true auto_send_outreach=false`), arming was refused
  with the same error and rolled back as well, so the opt-in switch is not a
  bypass of the guard.

Two runs after the gate was added prove it, and both are red on purpose. Each
found the remote database up to date and passed every schema check first:

- run `46512723782` (commit `f14ee45`) printed
  `auto_send_outreach on the deployed owner row: true` and failed. That log is
  also why the gate compares SQL words: `boolean::text` prints `true`, so the
  first cut's comparison to psql's `f` would have failed a disarmed row too.
- run `46513251437` (commit `5b3f24d`, the SQL-words comparison) printed

  ```
  auto_send_outreach on the deployed owner row: armed
  ##[error]auto_send_outreach is not false on the deployed owner row (66d2900b-ac0a-4a27-a35d-94f9bff0e3a8); the verifier fails while auto-send is armed.
  ##[error]Process completed with exit code 1.
  ```

  and never reached the guard test.

No green run has been observed since the gate was added. That needs the owner to
disarm the row and the workflow dispatched again.

Both arm attempts run inside transactions that are always rolled back, so the
verifier changes no deployed row. Disarming is the owner's call and the agent does
not flip it.

### Disarming auto-send

The verifier fails until the deployed owner row is disarmed. The owner does it in
the app:

1. Company tab → **AUTOPILOT PIPELINE** panel → **Disarm auto-send** (shown while
the pipeline is fully armed).
2. Or **PROFIT ENGINE** panel → **Stop engine** while the engine is running; it
sets `auto_send_outreach = false` too and pauses the mode.
3. If neither button is shown (engine stopped, discovery off), run this one
statement in the Supabase SQL editor. The guard never blocks a disarm, and the
verifier's own failure message prints the owner id to paste in:

   ```sql
   update public.business_settings
      set auto_send_outreach = false
    where owner_id = '<owner id from the failure message>';
   ```

Then run the deploy workflow again; a green run prints
`auto_send_outreach on the deployed owner row: disarmed` and goes on to the two
rolled-back arm attempts.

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

The deployed verifier `.github/scripts/verify-schema.sh` runs in the deploy
workflow and makes two arm attempts against the live owner row: one plain, and one
with the row disarmed and `email_ramp_enabled = true` set in the same transaction.
Each attempt asserts there is no `UPDATE 1` for the arming and that the guard
raised its `Auto-send stays off until` message, and each transaction is rolled
back. Before either attempt the verifier now requires the deployed owner row to
be disarmed: anything other than `disarmed` fails the job with the disarm steps
above, because the guard test disarms inside its own rolled-back transaction and
would otherwise pass against an armed live row.

## Setup

1. The migration is applied to the deployed database (deploy run `46480339718`
   reported the remote up to date). Run the deploy workflow again after any change
   to the migration or the verifier.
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
- **No live day on the deployed account yet.** The deployed owner has
  `approvedSends: 0` and `cleanDays: 0`, so the step has never advanced or
  regressed against real provider events.
- **Not looked at on a device.** The two screens changed (`Outreach`, `Providers`)
  are in the 0.16.0 (28) build (run `46459787744`), but were typechecked rather
  than used on a device, and phase 6 did not bump `app.json` `versionCode`.
- **Placement and bounce columns** on the Scoreboard are unchanged; this phase
  records nothing new there.
- Phase 7 (reply handling) is untouched; replies still route through the existing
  deterministic intent rules.
