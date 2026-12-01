# Super-agent roadmap bookmark

**Cursor: Phase 0 of 6 — Foundation. Status: in progress — step 4 of 5 complete.
Next action: phase 0 step 5 — the company rulebook: one versioned `rules.md`
loaded into every run and enforced in code.**

This file is the resume point for `docs/NOVA_OS_Super_Agent_Roadmap.md`. It exists so a
compacted session, a fresh checkout or a new agent never has to guess where the work
stopped.

## The bookmark rule

- **Before context is about to compact**, before a session ends, and at every phase and
  step boundary, rewrite the cursor line above and append a log line. Record the exact
  phase, the exact step, what was just finished and the next action. Never leave a phase
  boundary without updating it.
- **On every session start and immediately after a compaction**, read this file and the
  roadmap, then resume at the recorded point. Do not restart finished work and do not
  skip ahead.
- **Phases run in order, 0 → 6.** A phase is complete only when every acceptance
  criterion in the roadmap is met and the evidence is linked below.
- A bookmark may point at a phase whose criteria are only partly met: say so plainly in
  the status (for example `in progress — step 3 of 7`) rather than rounding up.

## Phase list (strict order)

| # | Phase | Status | Evidence |
| --- | --- | --- | --- |
| 0 | Foundation | in progress — step 4 of 5 complete | tag `v0.16.0-multiagent` (at `acf8ae1`); [`tool-inventory.md`](tool-inventory.md); `supabase/functions/_shared/tools/`; `supabase/migrations/20261201090000_phase0_run_log.sql`; `supabase/migrations/20261201093000_phase0_cost_guard.sql` |
| 1 | The Single Agent Loop | not started | — |
| 2 | Its Own Computer and Browser | not started | — |
| 3 | The Deliverable Factory | not started | — |
| 4 | The Company-Running Layer | not started | — |
| 5 | Memory, Evals and the Trust Ladder | not started | — |
| 6 | Hardening and Operations | not started | — |

Status values: `not started`, `in progress — step N of M`, `blocked — <reason>`,
`complete — <evidence>`.

## Log

- 2026-12-01 — roadmap adopted; bookmark created; Phase 0 not started.
- 2026-12-01 — super-agent roadmap made the plan of record in `AGENTS.md`; the two
  older roadmaps marked as history; position: phase 0 step 1.
- 2026-12-01 — phase 0 step 1 done: tagged `v0.16.0-multiagent` at `acf8ae1` (the
  0.16.0/28 APK build commit, rollback point) and wrote `docs/tool-inventory.md`
  (25 cloud handlers, 7 device tools, 9 entry points).
- 2026-12-01 — phase 0 step 2 done: one tool interface in
  `supabase/functions/_shared/tools/` — contract, schema validator, registry with the
  approval gate, structured failures and an output cap — and six tools wrapped over
  existing code (web_search, fetch_page, save_note, create_job, draft_email,
  send_email). 20 new tests.
- 2026-12-01 — roadmap diffed against the source document at token level: 9 change
  blocks, all accounted for (the bookmark line and 8 code-fence language tags); no
  dropped or reworded content, so the roadmap file was not edited.
- 2026-12-01 — phase 0 step 3 done: `runs`, `steps`, `tool_calls` and `approvals` added
  by one additive migration, owner-scoped with RLS on all four. The local Postgres
  suite gained 9 assertions (156 passed, 0 failed; the paused-audit E2E is 11/11) and
  applies the migration against a fresh database. Next: step 4, the cost guard.
- 2026-12-01 — same-owner guard added to the run log: `steps`, `tool_calls` and
  `approvals` now reference `runs (id, owner_id)` instead of `runs (id)`, so a row
  whose owner does not own its run is refused by Postgres even when RLS is
  satisfied. Three new assertions prove the refusal for each table, plus a
  positive control that the owning owner can still write.
- 2026-12-01 — phase 0 step 4 done: `_shared/tools/cost_guard.ts` holds the three
  hard caps in code (25 steps per run, 200k tokens per run, 100 cents per UTC
  day), stops a run with status `stopped` and a prefixed `stop_reason` the moment
  a cap is hit, and reserves the estimate through `daily_spend_reserve`, which
  locks the day's row so parallel workers cannot both pass. `daily_spend`,
  `daily_spend_reserve`, `daily_spend_reconcile` and `daily_spend_state` are one
  additive migration; `runs.stop_reason` was added. 12 new offline tests,
  including a forced-runaway loop that stops at 25 steps inside the daily cap.
  Next: step 5, the company rulebook.
