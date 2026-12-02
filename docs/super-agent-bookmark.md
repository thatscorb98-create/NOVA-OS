# Super-agent roadmap bookmark

**Cursor: Phase 1 of 6 — The Single Agent Loop. Status: in progress — step 5 of
7 done (context management). Phase 0's criteria 1–3 are met; criterion 4 (the Expo
app run on a device) is recorded as blocked, not met: no device or emulator
exists in this environment, and building, bundling and typechecking the app is
the most that could be shown here. Next action: phase 1 step 6, the Expo app
changes — goal input with a budget cap, the live run view, approval cards with
Approve / Edit / Reject, the Stop button wired to the kill switch, and realtime
subscriptions to runs and approvals.**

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
| 0 | Foundation | criteria 1–3 met; criterion 4 blocked — no device or emulator exists here, so the app was built, bundled and typechecked but never run | tag `v0.16.0-multiagent` (at `acf8ae1`); [`tool-inventory.md`](tool-inventory.md); [`../rules.md`](../rules.md); `supabase/functions/_shared/tools/` (`handler-tools.ts` wraps all 25 job kinds, `agentToolRegistry()` registers the 28 Phase 0 tools — 30 with Phase 1's `write_plan` and `read_stored_output` — and the registry writes `tool_calls` through `logging.ts`); `supabase/migrations/20261201090000_phase0_run_log.sql`; `supabase/migrations/20261201093000_phase0_cost_guard.sql`; `supabase/migrations/20261201120000_phase0_daily_cap_in_ai_reserve.sql`; live run `3003338a-87ca-4566-8f97-f91a2f644a8a` read back to [`phase0-run-evidence.json`](phase0-run-evidence.json) |
| 1 | The Single Agent Loop | in progress — step 5 of 7 (context management) | `supabase/functions/_shared/agent/loop.ts`; `supabase/functions/_shared/agent/prompt.ts`; `supabase/functions/_shared/agent/planning.ts`; `supabase/functions/_shared/agent/context.ts`; `supabase/functions/_shared/tools/registry.ts`; `supabase/functions/_shared/tools/wiring.ts`; `supabase/functions/tests/agent_loop_test.ts`; `supabase/functions/tests/approval_gate_test.ts`; `supabase/functions/tests/system_prompt_test.ts`; `supabase/functions/tests/planning_test.ts`; `supabase/functions/tests/context_test.ts` |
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
- 2026-12-01 — the daily cap moved into `ai_reserve`, so it applies to every
  model call rather than only to callers that remembered the guard. One additive
  migration replaces `ai_reserve` (refuses with `daily_cap`, writes a `refused`
  ledger row, charges neither ledger) and `ai_settle` (swaps the estimate for the
  real cost on the day total), and adds `daily_cap_cents()` as the one place SQL
  states the 100-cent cap. `cost_guard.ts` no longer writes the day — its store
  port is `readDaily` + `stopRun` — so the guard is a cheap early check and
  `ai_reserve` stays the authority. 9 new Postgres assertions (178 passed) and
  the reworked guard still proves both runaway cases; 152 Deno tests, 11/11 E2E.
  Known edges, documented in the migration: a call that settles after UTC
  midnight reconciles against the new day (bounded by one estimate), and
  `ai_fail` keeps the cents charged but adds no tokens.
- 2026-12-01 — phase 0 step 5 done: `rules.md` v1 at the repo root is the
  versioned rulebook (five rules, each naming where code refuses it), and
  `_shared/tools/rules.ts` is the same rules as data with `rulesPrompt()` for the
  model and `findForbiddenSecrets()` / `outcomePromiseIn()` /
  `shouldAskForHelp()` as the enforcement. The registry now refuses an approved
  send that carries a card number, security code, password or national ID, and
  an approved send that promises a guarantee, a #1 ranking or a revenue increase;
  a test reads `rules.md` and fails on any drift from the code. 12 new tests.
- 2026-12-01 — Phase 0 acceptance criteria checked honestly. Demonstrated: the
  forced runaway stops at the step cap inside the daily cap (offline test, and
  the same cap in Postgres). **Open (3 of 4):** (a) the registry writes nothing
  to `tool_calls`, and only 6 of the 25 cloud handlers are wrapped, so "every old
  capability invoked through the registry with a logged result" is not true; (b)
  no run has ever been produced, so "open any run in Supabase and see every step,
  tool call, cost and decision" is a schema that exists, not a thing shown; (c)
  the Expo app's files are untouched, but it has not been built or run against
  this branch from this environment. Those three are the next action.
- 2026-12-02 — rulebook drift removed. `rules.md` and `rules.ts` no longer claim
  that a spend tool cannot be registered as idempotent, or that anything reads a
  trust-ladder flag: the unused `TRUST_LADDER_ENABLED` constant is gone and every
  `enforcedBy` now names the approval gate that actually runs in
  `createToolRegistry()`. Rule 3's card filter requires 4-digit grouping or an
  issuer prefix plus a Luhn checksum, so a long order number passes; the
  password filter wants a credential-shaped value, and the national-ID keyword
  needs an explicit assignment, so honest copy passes. Rule 4's promise patterns
  now skip negated sentences and fixed-price promises. A test asserts that
  `rules.md` makes no claim the code does not perform. 8 new tests; the whole
  Deno suite is 160 passed, 0 failed.
- 2026-12-02 — registry run log. Every call — success, unknown tool, invalid
  input, secret refusal, approval refusal or throw — is handed to
  `ctx.recordToolCall` when the loop sets `runId`, and `_shared/tools/logging.ts`
  inserts exactly one `tool_calls` row with the run, owner, tool, risk, ok,
  duration and an input fingerprint. The row never holds the input, so a card
  number refused by rule 3 is not stored; a failed insert is reported through
  `ctx.log` and does not change the call's result. `loggedToolContext()` and
  `coreToolContext()` build the context. 4 new tests with a fake writer.
  Acceptance criterion (a) was still open for one reason only: 19 of the 25 cloud
  handlers were not registered yet.
- 2026-12-02 — all 25 cloud handlers registered. `_shared/tools/handler-tools.ts`
  describes every kind in `HANDLERS` with its own schema, risk class and the
  inventory's idempotency flag. Three kinds (`memory.remember`,
  `echo.draft_email`, `relay.send_email`) keep their core aliases (`save_note`,
  `draft_email`, `send_email`) instead of a duplicate row, so 22 new tools bring
  the registry to 28 and all 25 kinds are reachable. (The earlier note said 19
  because it counted all six core tools as handler wrappers; `web_search`,
  `fetch_page` and `create_job` are not job kinds.) Each tool builds the
  `JobContext` the handler expects, with the run id standing in for the queued
  job id — the owner when there is no run — and drops checkpoints rather than
  writing to a job it does not own. `coreToolRegistry()` became
  `agentToolRegistry()`, registering the six core tools plus the 22 handler
  tools. A handler that reports `ok: false` in its result (`ai.probe`) is logged
  as a failed call, not a success. 12 new tests: every kind has exactly one
  spec, one registry reaches all 25 without duplicates, the production registry
  wraps every handler, a logged handler call, a throw, a reported failure,
  approval refusals for `relay_auto_send` and `ai_probe`, a card number refused
  before approval, unknown fields refused, an uninstalled handler, a call with
  no run, and the rehearsal stage enum against `REHEARSAL_STAGES`. Whole suite:
  172 passed, 0 failed. Criterion (a) is closed in code; the live `tool_calls`
  row still needs a real run, which is criterion (b). Next action: produce one
  real run against Supabase, then build/run the Expo app against this branch —
  then start Phase 1 step 1.
- 2026-12-02 — money state is approval-only. `Tool` gained an optional
  `requiresApproval` flag, and `createToolRegistry()` now demands an approval for
  it exactly as it does for `spend` and `external_send`, naming the tool and its
  risk in the refusal. `relay.create_payment_intent` and `relay.record_payment`
  set it, so the model can no longer record money state on its own decision while
  their risk class stays `write` (which is what `tool_calls.risk` stores). Two new
  tests: both tools are refused without an approval, an approval naming the other
  payment tool is not a pass, both run with their own approval, the refusal is
  logged with risk `write`, and an ordinary write tool still runs unapproved.
  Suite: 174 passed, 0 failed.
- 2026-12-02 — live-run harness written. `scripts/phase0-live-run.ts` creates one
  `runs` row in the live database, drives five calls through the real
  `createToolRegistry()` with `toolCallLogger` as the sink, writes one `steps` row
  per call plus a closing note, and closes the run. It refuses to exit green
  unless five `tool_calls` rows and six `steps` exist, the two money-state calls
  and `send_email` are refused by the approval gate, and the run is `done`; it
  writes the readback to `docs/phase0-run-evidence.json`. It calls no model and
  moves no money. Next action: land it, apply the three Phase 0 migrations with
  `supabase db push` and run the harness through Actions, then read the evidence
  back.
- 2026-12-02 — the live run found a real bug and it is fixed. `save_note` wrote
  `source: 'tool'` to `company_memory`, but the phase 1 table allows only
  `owner, agent, nova, mission, conversation, local_sync, system`, so Postgres
  refused every note with `company_memory_source_check`. The tool now writes
  `agent` (the registry acts for the agent), and the save_note test no longer
  asserts the old value: it asserts the row's source is inside that exact list
  and that it is `agent`. Suite: 174 passed, 0 failed. This is the class of
  defect the live run exists to catch — the offline tests had locked in the
  invalid value.
- 2026-12-02 — Phase 0 criterion 2 met: one real run against the live Supabase
  project. `runs` row `3003338a-87ca-4566-8f97-f91a2f644a8a` (owner
  `66d2900b-…`, status `done`, cost `0.0000`) holds 6 `steps` and 5 `tool_calls`
  written through the real registry and `toolCallLogger`: `fetch_page` ok,
  `save_note` ok, and `relay_create_payment_intent`, `relay_record_payment` and
  `send_email` refused with `approval required: "<tool>" (<risk>) needs an
  approved call for this exact tool.` The readback is committed as
  `docs/phase0-run-evidence.json`; the harness exits non-zero unless every row
  and every refusal above is what it read back. No model was called, no money
  moved, and no trust flag was touched (`payments_live`, `stripe_live_mode`,
  `auto_send_outreach` are untouched — the owner row still has
  `auto_send_outreach = true`, which this work did not change).
  Transport limitation, recorded so nobody mistakes it for a property of the
  app: the harness connects to the pooler over the Supabase CLI's session-pooler
  URL, whose certificate chains to Supabase's own CA, which Deno's bundled roots
  do not carry, so the driver prints `TLS connection failed … Defaulting to
  non-encrypted connection` and sends over plaintext. Edge functions reach
  Postgres through Supabase's own SSL configuration, so this is a harness-only
  caveat; anything longer-lived should pin `prod-ca-2021.crt`. Remaining Phase 0
  item: criterion 4, the Expo app built and run against this branch.
- 2026-12-02 — Phase 0 criterion 4, part one: the app builds. There is no
  lockfile in the repo, so `node_modules` (an earlier `deno install` artefact)
  was moved aside and `npm install` resolved 526 packages cleanly, running the
  `assets` postinstall. `npx expo export --platform android` succeeded and wrote
  a 5.7 MB Hermes bundle to `/tmp/expo-export` (`_expo/static/js/android/`
  `entry-2c52e4ebaff3324d40d36860e70773dc.hbc` plus `metadata.json`), so the
  untouched app tree still bundles against this branch. `npm run typecheck` now exits 0 and checks the app: `tsconfig.json`
  excludes `scripts` as well as `supabase/functions`, because the Deno
  harness `scripts/phase0-live-run.ts` imports the edge functions and tsc
  still adds any file an included file imports — excluding the edge
  functions alone was not enough. One honest limit remains: nothing was
  run on a device or emulator (none exists here). A lockfile was generated by the install and deliberately
  not committed: choosing pinned versions is a decision nobody asked for.

- 2026-12-02 — Phase 0 criterion 4, final word: blocked, not met. The criterion
  asks for the Expo app built and run against this branch. It builds: `npm
  install` resolved 526 packages (the repo has no lockfile), `npx expo export
  --platform android` wrote a 5.7 MB Hermes bundle, and `npm run typecheck`
  exits 0 now that `tsconfig.json` stops pulling the Deno trees in. What cannot
  happen here is the run: this environment has no device, no emulator and no
  Android runtime, so no screen has ever been driven by this app. Recorded as an
  environment limitation rather than rounded up; `android-apk.yml` is the route
  to a real device.
- 2026-12-02 — Phase 1 step 1 done: the loop skeleton. `_shared/agent/loop.ts`
  exports `runAgentLoop()`. Each step re-reads the run (so a Stop pressed
  elsewhere wins), builds the system prompt from `rulesPrompt()` plus identity,
  working notes and the output contract, and calls `guardModelCall` before the
  model (run step and token caps, then today's spend against the daily cap). It
  logs one `model` step and one `tool` step per call, executes tools only through
  the registry with its approval gate, caps a tool result at 4000 characters
  before re-sending it, and ends `done`, `failed`, or `stopped` with
  `step_cap` / `token_cap` / `daily_cap` / `run_closed`. A `daily_cap` refusal
  from the ledger after the guard allowed the step stops the run the same way,
  and so does a kill-switch refusal. 14 offline tests; suite 188 passed, 0
  failed; `deno check` clean on the new files. Not done in this step by design:
  approvals do not pause a run yet (a refused send or spend is logged and handed
  back to the model), and planning, compaction, a real model adapter (no
  `NIM_API_KEY`) and the repeated-action detector are later steps. Next action:
  step 2, approval gating.

- 2026-12-02 — Phase 1 step 2 done: approval gating. A call the registry puts
  behind an approval (`external_send`, `spend`, or `requiresApproval`, asked
  through the new `ToolRegistry.approvalFor()`) now pauses the run instead of
  running: `_shared/agent/loop.ts` stores the exact call through
  `ApprovalPort.request()` (which moves the run to `waiting_approval`), saves
  the conversation as a `note` step through `RunContextPort.save()`, and
  returns `waiting_approval` with the approval id. Resuming with
  `{ resume: { approvalId } }` loads the stored conversation and the decision:
  `approved` runs the model's call once with the owner's approval, `edited` runs
  the owner's input, `rejected` runs nothing and hands the model a rejection as
  the tool result, and a `pending` decision re-reports the pause without a step.
  The run is moved back to `running` by `RunLoader.restart()` only after a
  decision, and the registry's own gate stays in place as the second line of
  defence. A missing conversation or a missing approval fails the resume
  honestly instead of guessing. 10 new offline tests in
  `approval_gate_test.ts`; the step 1 spend test was updated because the
  behaviour it described changed (it now pauses, and still never runs). Suite:
  198 passed, 0 failed; `deno check` clean. Not done in this step: the Expo
  cards that decide (step 6), a Supabase adapter for the two new ports (they
  land with the worker wiring), planning and compaction, and a real model
  adapter (no `NIM_API_KEY`). Next action: step 3, the system prompt structure.

- 2026-12-02 — Phase 1 step 3 done: the system prompt structure. The prompt moved
  out of `loop.ts` into `_shared/agent/prompt.ts`, built from five sections in the
  roadmap's order: identity and mission (one paragraph naming Local Reach
  Workshop, the fixed-scope deliverables and the one-goal-per-run boundary); the
  hard rules, which are `rulesPrompt()` verbatim so the rulebook the registry
  enforces is the text the model reads; current company state, rendered from a
  `CompanySnapshot` (offers and prices, pipeline counts, open jobs, constraints,
  plus the source and the time it was read) — with no snapshot the section says
  the state was not loaded, carries no number at all and forbids guessing;
  tool guidance derived from `ToolRegistry.definitions()` and
  `approvalFor()`, so every tool the run really has is listed once with its risk
  and whether it pauses for an approval, followed by when to plan, when to ask
  and how to report a blocker; and the output contract (done / blocked / needs
  owner). `runAgentLoop()` takes an optional `company` snapshot and passes the
  real tool list, and the prompt stays deterministic for the same inputs. 13 new
  offline tests in `system_prompt_test.ts`, including one that drives the loop
  and checks the prompt it actually sends. Suite: 211 passed, 0 failed; `deno
  check` clean. Not done in this step: nothing reads a `CompanySnapshot` from the
  database yet — the loop takes it as input and the worker wiring will load it;
  planning, compaction, a real model adapter (no `NIM_API_KEY`) and the
  repeated-action detector remain later steps. Next action: step 4, planning
  behaviour.

- 2026-12-02 — Phase 1 step 4 done: planning behaviour. A new scratchpad tool,
  `write_plan` (`_shared/agent/planning.ts`, risk `write`, registered in
  `agentToolRegistry()`), validates a plan of at most twelve lines and returns it;
  the loop holds the plan, records it as a `note` step and re-reads it from the
  stored conversation after a resume. The loop enforces the roadmap's rule: once a
  run has taken three steps with no plan, every call except `write_plan` is
  refused — the call does not run, its `tool` row is logged as `plan_required` and
  the model gets that refusal as the tool result; two ignored requests stop the
  run with `stopReason: 'plan_required'` instead of running unplanned. A plan is
  shown to the model again every five steps with a written review message, a
  replacement keeps its revision count (`replaced`, `revisions` in the note row),
  and the prompt gains the planning rule only when the registry carries the tool,
  so a run without it is not enforced. 13 new offline tests in
  `planning_test.ts`; suite 224 passed, 0 failed; `deno check` clean.   Limit, stated plainly: enforcement starts at the fourth step, and the "more
  than three steps" judgement is still the model's before that point. Not done:
  context compaction and summary storage (step 5), a real model adapter (no
  `NIM_API_KEY`), and a scratchpad row of its own — the plan lives in the run log
  and the conversation. Next action: step 5, context management.

- 2026-12-02 — the planning rule and its enforcement now count the same unit.
  They disagreed: `planningGuidance()` told the model to write the plan "before
  the fourth step", while the loop compared its log-row index against
  `PLAN_AFTER_STEPS`, and one turn is several rows — a model row plus one row
  per call — so a run could be refused while taking its second step, with only
  one action done. `loop.ts` now counts **steps of work**, one model call each:
  `planSteps` starts from the `assistant` messages of the conversation a resumed
  run loaded (a turn interrupted by an approval was saved with its message, so it
  counts too) and moves by one per completed turn. The threshold reads that
  counter, so three steps run unplanned and the fourth may only write the plan,
  exactly what the prompt says; the missing-plan error still reports
  `PLAN_AFTER_STEPS`. The five-step re-read counts the same steps, so it lands
  five model calls after the plan instead of roughly two and a half turns.
  `at_step` in the plan `note` row is that step count, not the row index.
  `handler_tools_test.ts` now pins the production registry at 29, and
  `docs/tool-inventory.md` says 29 too. A resumed run also counts the steps it
  already took (the `assistant` messages in the conversation it loaded), the
  step an approval interrupted included, and the loop increments once per turn
  it starts from there, so a resume does not earn extra unplanned steps. Tests:
  `planning_test.ts` proves three reads run and the fourth is refused, the
  re-read lands on the fifth step, an unplanned run stops after three actions, a
  resumed run is refused on its fourth step counted from its stored ones, and the
  prompt states the number the loop enforces. Suite: 225 passed, 0 failed;
  `deno check` clean. Next action: step 5, context management.

- 2026-12-02 — Phase 1 step 5 done: context management. A new
  `_shared/agent/context.ts` keeps the last four steps in full and replaces
  older ones with one deterministic summary (no model call, so it costs
  nothing and cannot invent a step): each dropped step and its tool outcome is
  listed, any stored-output reference id is carried, the summary is sent as
  context and recorded as a `note` step, and it says how many steps were
  summarised. A plan the run still follows is carried inside a fenced block and
  `recoverPlan()` reads it back, so a resumed run whose `write_plan` result was
  summarised away still has its plan. A tool result over 1,200 characters is
  stored through the new `ToolOutputStore` port under a stable `out_<hash>` id
  and the model is told the id plus how to re-fetch it; the new
  `read_stored_output` tool reads it back in 4,000-character windows with
  `next_offset`, so a huge result never floods the context twice. Without a
  store the message says the rest was not kept rather than implying it is
  reachable. Every model call now carries a `tier`: routine steps use the
  cheapest model; planning, a plan review and a run started with `writing: true`
  are escalated, and each model step row records the tier it used. The
  production registry gains `read_stored_output` (30 tools). 17 new tests in
  `context_test.ts`; suite 242 passed, 0 failed; `deno check` clean. Limits:
  neither store has a Supabase adapter yet (both are ports, landing with the
  worker wiring), summaries are deterministic rather than model-written, and
  the registry's own output cap still bounds what a tool can return before the
  loop's inline cap applies. No live model call was possible (no `NIM_API_KEY`).
  Next action: step 6, the Expo app changes.
