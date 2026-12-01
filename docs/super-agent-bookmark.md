# Super-agent roadmap bookmark

**Cursor: Phase 0 of 6 — Foundation. Status: in progress — step 3 of 5 complete.
Next action: phase 0 step 4 — the cost guard: hard caps on steps per run (25),
tokens per run and dollars per day, checked before every model call, failing
closed with status `stopped` and a reason.**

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
| 0 | Foundation | in progress — step 3 of 5 complete | tag `v0.16.0-multiagent` (at `acf8ae1`); [`tool-inventory.md`](tool-inventory.md); `supabase/functions/_shared/tools/`; `supabase/migrations/20261201090000_phase0_run_log.sql` |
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
