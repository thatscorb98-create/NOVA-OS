# Changelog

All notable changes to NOVA OS. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow semantic versioning. Every Android build carries the `versionCode` from `app.json`.

## [Unreleased]

Autonomy roadmap **phase 6 — controlled live sending**. Built and tested locally;
not applied to the deployed database, and no email has been sent live. Evidence:
`docs/phase-6-controlled-sending.md`.

### Added

- **A derived send ramp.** `email_ramp_evidence()` and `email_ramp_state()` compute
  the step from history — 5 a day, 10 after three clean days, 20 after six — so
  nothing schedules it, nothing stores it and a crash cannot skip a step. A clean
  day is a UTC day with a non-test send, no complaint and under 2% bounces; idle
  days are skipped; a breaker trip drops the step straight back to 5.
- **`business_settings.email_ramp_enabled`** (additive, off by default). Turned on,
  `email_send_allowance` reports `least(daily_email_cap, step)` as `dailyCap`, so
  the ramp can only lower a cap, never raise one.
- **An arm guard.** A trigger on `business_settings` refuses `auto_send_outreach`
  until 50 approved sends, no citation override and a clean breaker record exist,
  and the error names what is missing. The app's quick-start no longer arms
  auto-send; it says why.
- **Citations in the approval queue.** An expanded draft lists the fact each
  sentence cited (kind and text), plus the template reason when the model's copy
  was refused.

### Changed

- `relay.send_email` takes its daily cap from `email_send_allowance` — the same
  reader the Providers panel uses — instead of the raw setting, so the ramp binds
  the send gate.

## [0.16.0] — 2026-11-30

Twenty-eighth Android release (`versionCode` 28). Autonomy roadmap **phase 5 —
guarded, A/B-tested outreach copy**. Evidence: `docs/phase-5-outreach-copy.md`.

### Added

- **`_shared/copy.ts`.** The copy guard and the assembler. The model writes one
  opener and one value sentence; code writes the subject, greeting, catalogue
  service line, price, delivery window, STOP line and signature. Every rule from
  the roadmap is enforced here — citations of this lead's facts only, digits
  only inside a cited fact, no currency, URL, email, superlative, guarantee,
  urgency, recipient claim, instruction or model mention, at most 30 words and
  one sentence per field, and capitalised names only from the business, contact,
  company and service names. One violation and the template is used instead.
- **`outreach_messages.variant` / `citations` / `fallback_reason`** (additive) and
  **`outreach_variant(lead_id)`** — a hash of the lead id splits leads into
  `template` and `llm` arms, so a follow-up stays in its arm and both arms see
  comparable leads.
- **`copy_variants()`** — owner-scoped sent / delivered / replied / positive per
  arm, plus `min_sample` (500). It reports counts and never declares a winner.
- **Scoreboard → Copy test** section: both arms side by side, no verdict under
  500 sends per arm.
- **`echo.draft_email` v2** calls the phase 3 gateway inside the `llm` arm only,
  with `copy:<leadId>:<facts hash>` as its idempotency key so a retried draft is
  not paid for twice, and records the model's cost on the message's job log.

### Changed

- **Follow-ups:** at most two per thread (`follow_up_cap`), none after a STOP,
  `not_interested` or complaint intent, and a follow-up inherits its original
  message's `variant`.
- **AI gateway screen** simplified: one request helper instead of three copies of
  the client/busy/error boilerplate, and the trailing explainer panel removed
  (the same facts sit next to the switch and the budget).
- **`facts.ts`:** email extraction uses a global matcher and an anchored
  validator instead of resetting `lastIndex` on a shared global regex.

## [0.15.0] — 2026-11-30

Twenty-seventh Android release (`versionCode` 27). Autonomy roadmap **phase 3 —
server-side model gateway with budget enforcement** (first shipped as 0.14.0 code),
its **System → AI panel**, and **phase 4 — lead facts and `sterling.analyze`**.
Evidence: `docs/phase-3-model-gateway.md`, `docs/phase-4-lead-analyst.md`.

### Added

- **`_shared/llm.ts`.** One entry point, `structuredCall`: reserve a cost, call
  NVIDIA NIM's OpenAI-compatible API, parse one JSON object, validate it against
  a schema written in code, settle the row. Timeouts (default 30s), bounded
  retries (2), an idempotency key per job, and no tool access at all.
- **`business_settings.ai_enabled`** (default false) — the owner kill switch,
  read inside `ai_reserve` before anything is sent.
- **Budget reservation.** `ai_reserve`, `ai_settle`, `ai_fail`, all service-role
  only. `ai_reserve` takes a row lock on the settings row, charges the estimate
  immediately and refuses with `kill_switch`, `budget_exhausted` or `duplicate`;
  `ai_settle` reconciles to real token counts; `ai_fail` marks a call that never
  answered and keeps its reservation charged rather than refunding a bill that
  may already exist.
- **`ai_ledger` audit columns** (additive): `idempotency_key`, `input_fact_ids`,
  `output` (truncated above 8,000 characters), `validator`, `validator_reason`,
  `latency_ms`, `attempts`; unique idempotency key per owner.
- **`ai_gateway_state()`** — owner-scoped switch, budget, spend and last ten
  calls.
- **`ai.probe` job** — one instruction, one strict two-field schema, reports
  whether the model's own word count matched. 19 unit tests in
  `supabase/functions/tests/llm_gateway_test.ts`.
- **System → AI panel** (`/ai`, `src/app/ai.tsx`) and a summary panel on the
  System tab. Switch the gateway on and off, set the budget in currency units,
  see spent/remaining and the last ten calls with purpose, status, validator,
  tokens and cost, and queue a probe (optionally draining the worker). Writes go
  through `set_ai_gateway()`, which refuses a zero budget with the switch on and
  a budget below what was already spent.
- **Phase 4 — `lead_facts`.** Owner-scoped facts extracted by code from the
  evidence `atlas.research` just stored (phone, address, hours, services, price
  signal, about, contact), deduped per lead and traceable to a source URL. The
  model never writes one.
- **`sterling.analyze`** — STERLING picks one *enabled* catalogue service using
  only stored facts, cites at most six fact ids, and returns five fields. The
  service id is an enum of the owner's enabled catalogue inside the schema; fact
  ids are checked against this lead; a rationale that states a price is refused;
  low-confidence, fact-less, switched-off or failed calls record the
  deterministic fallback from `sterling.score` instead. `leads.analysis`,
  `analysis_at`, `analysis_confidence` and a `lead_research` row record each
  verdict, and a disqualify demotes a qualified lead to `rejected`.

### Fixed

- The 0.14.0 note below said the phase 2 SQL had not been executed. Both phase 1
  and phase 2 migrations were applied on 2026-11-30 through the deploy workflow
  (run `46355555691`) and verified over psql: migration rows, `scoreboard` and
  the four rehearsal functions, `ai_ledger` and `audit_runs`, and
  `scoreboard()` returning `jsonb`. The exit tests for both phases are still
  outstanding.

### Notes

- The phase 3 migration is applied and verified on the deployed database (run
  `46357536147`); phase 4's migrations are applied by the deploy workflow. No call
  has reached NVIDIA: the gateway stops at `no_key` until the owner adds
  `NIM_API_KEY` to edge secrets, and the analyst records its fallback meanwhile.
  `payments_live`, `stripe_live_mode` and `auto_send_outreach` remain false. The
  phase 1 and 2 exit tests are still outstanding.

## [0.14.0] — 2026-11-30

Twenty-sixth Android release (`versionCode` 26). Autonomy roadmap **phase 1 — end-to-end
rehearsal harness** and **phase 2 — measurement layer**. Evidence:
`docs/phase-1-rehearsal-harness.md`, `docs/phase-2-measurement.md`.

### Added

- **Rehearsal harness.** `audit_runs` gains `kind` (`dry_run` | `rehearsal`), a stage cursor,
  `next_action`, the seed addresses and a `waiting` status; `dry_run = (kind = 'dry_run')` keeps the
  phase 9 audit honest. `start_rehearsal_run` creates two `is_test` seed leads from the
  owner-controlled domain and refuses to start before the compliance footer is set.
- **`rehearsal.run`** walks one stage per job: lead, research, verify, draft, send, placement,
  reply, inbox, reply draft, quote, checkout, payment, production, QA, delivery, report. It stops
  with `waiting` on the human steps and resumes from the app.
- **Placement recording.** `record_rehearsal_placement` lets the owner mark inbox, spam or missing
  per seed provider; `missing` fails the run and only the owner can call it.
- **Rehearsal screen.** System → Cloud → **Run a rehearsal**: start a run, watch each stage,
  record placement, continue after each manual step.
- **Phase ledger backup.** `docs/autonomy-phase-ledger.md` mirrors the autonomy phase table so a
  compacted session can recover the plan and its status from the repository itself.

- **Scoreboard (phase 2).** `scoreboard()` returns the funnel with raw `n`, 30-day deliverability,
  cost (`provider_calls`, `ai_ledger`, `owner_minutes`), health and a verified-revenue-minus-costs
  headline. `is_test` is excluded from every count, a zero denominator returns `null` rather than
  0%, and any rate is withheld until the step before it has 30 rows
  (`src/lib/cloud/scoreboard-math.ts`). System → **Scoreboard**.
- **Cost tables.** `discovery_runs.provider_calls`, `orders.owner_minutes` and `ai_ledger`
  (reserved → settled, owner-readable, service-writable) are in place for phase 3 to spend against.

### Notes

- The phase 1 exit test (both seed providers, then one owner-run live payment and hand refund) has
  not been run. The phase 2 SQL has not been executed: this workspace has no Postgres and no
  Supabase CLI, so it is written and reviewed but unrun. `payments_live`, `stripe_live_mode` and
  `auto_send_outreach` remain off.
- Checked this round: `deno check`, `npm run typecheck`, the rehearsal and scoreboard unit tests, the
  full Deno suite (71 tests) and an Android Expo export.

## [0.13.0] — 2026-11-30

Twenty-fifth Android release (`versionCode` 25). Autonomy roadmap **phase 0 — safety
baseline**. Evidence page: `docs/phase-0-safety-baseline.md`.

### Added

- **Compliance footer.** `business_settings` gains `sender_name`, `postal_address` and `reply_to`.
  The sender name and a real postal address are required: `relay.send_email` and `relay.auto_send`
  refuse every cold email without both. The footer is appended by code at send time, once, and the
  STOP line is added when a body lacks it. Company has a **Compliance footer** panel that saves the
  three fields and says plainly whether cold email may pass the gate.
- **List-Unsubscribe.** Sends carry `List-Unsubscribe: <mailto:…?subject=unsubscribe>` and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` when a reply-to address is set. AgentMail's
  acceptance of the headers is unproven; a rejection fails the send visibly.
- **Deliverability breaker.** `email_send_allowance` now reads the trailing 30-day bounce rate and
  complaint count and trips on any complaint, or on a bounce rate over 3% once 10 sends are in the
  window. The worker stores the reason in `email_breaker` and one blocked `company_cycles` row per
  day. Providers → Outbound limits shows the numbers.
- **Freshness gate.** A first-touch draft whose newest evidence is older than 7 days is not sent; the
  refusal names the age and `sentinel.verify_lead` is queued once per lead per day.
- **Geography gate.** Cold email only goes to a lead inside `geography[]`; with no areas configured the
  default is the United States. Replies and follow-ups are exempt.
- **`is_test`** on `leads`, `deals`, `outreach_messages` and `orders`, copied through from the lead.
  `nova_conversion_metrics` and the breaker exclude test rows.

### Changed

- `business_health` returns `sender_name`, `postal_address`, `reply_to`, `geography`, `industries` and
  `weekly_email_cap`, so the app can show what the gate will enforce.
- `sendEmail` accepts a `headers` object for the unsubscribe headers.

### Notes

- Suppression was already checked at draft and send time; phase 0 keeps both checks and tests the send
  side explicitly.
- The `search` edge function is kept: the app's chat search calls it, while discovery calls
  `_shared/providers/search.ts` directly.
- 18 new unit tests pass (`deno test supabase/functions/tests/phase0_safety_test.ts`). A pre-existing
  failure in `supabase/tests/phase9_policy_test.ts` ("discovery already attempted today is not work
  again") also fails on the previous commit and is untouched here.

## [0.12.0] — 2026-11-30

Twenty-fourth Android release (`versionCode` 24).

### Added

- **Start here card** on the Company screen: it reads the stored settings and names the single next
  step (price a service → start the engine → let the loop find leads → read the first reply), shows
  which steps are already done, and puts Pipeline, Outreach, Quotes, Finance, Studio and Delivery one
  tap away. A step is only marked done when the stored state says so.
- The owner's autonomy roadmap is now in the repository as
  `docs/Local-Reach-Workshop-Autonomy-Roadmap.md`, with its phase table mirrored in `AGENTS.md`, so it
  survives compaction and is read at the start of every session.

### Changed

- Company no longer repeats six navigation buttons in three rows inside the discovery panel; the
  Start here card is the single place to move between screens.
- “Arm the pipeline · 10 a day” is now “Quick start · 10 a day”, and both engine panels say that quick
  start and Start engine are the same engine with different caps.
- Home's shortcut row now leads with **Company** (previously Mail), next to Mail and Limits.

## [0.11.0] — 2026-11-29

Twenty-third Android release (`versionCode` 23).

### Added

- **Reply inbox polling** (`closer.check_inbox`): reads the AgentMail inbox and records replies through
  the same `record_email_event` function the webhook uses, so intent, suppression and deal-stage moves
  stay identical. It only matches on a provider `in_reply_to`, never on the sender, skips its own
  outbound copies, skips replies already recorded (webhook or poll), and never sends. The scheduler
  queues it every ten minutes while the company is not paused.
- **Weekly email cap**: `business_settings.weekly_email_cap` (rolling seven days, default 100) enforced
  in the send gate next to the daily cap, so `relay.send_email` and `relay.auto_send` both respect it.
- **`email_send_allowance`**: one server function returning both caps, both counts, remainders, whether
  sending is allowed and the reason. The send gate and the app read the same answer.
- **Providers → Outbound limits and inbox**: today's and the week's send usage, one-tap daily/weekly
  cap changes, the last inbox check and a "Check inbox now" action.
- Five unit tests for the inbox rules (16 in total with scoring and verification).

## [0.10.0] — 2026-11-29

Twenty-second Android release (`versionCode` 22).

### Added

- **Agent activity timeline** (`/activity`, from Agents or the Home operations feed): every queued
  action and every NOVA decision, newest first. Tap one to open what it touched — the drafted email
  with its full body, the outreach that was sent, the lead that was found, the score with its
  reasons, or the lead check that rejected a page — plus the log lines that job wrote.
- **SENTINEL lead verification** (`sentinel.verify_lead`) between discovery and research. It reads the
  page again and rejects parked domains, listicles, blogs, directory pages, thin pages and pages
  with no business evidence. Unreadable pages are stored as unverified, never as a pass.
- **Verification on the lead**: `verified`, `verification` and `verification_reason`, shown on the
  Company list and in the activity detail. Scoring refuses to score a rejected lead.
- **Leads found by a search**: `discovered_by_job_id` ties each business to the discovery job that
  returned it, so one action's results can be listed.
- Unit tests for verification (5) alongside the scoring tests; 11 in total.

## [0.9.0] — 2026-11-29

Twenty-first Android release (`versionCode` 21).

### Added

- **Profit Engine panel** on Company: start/stop, daily lead cap (1–200), qualification threshold
  presets, the criteria the run should look for, an optional free-text search focus, and a dashboard
  of leads, emails, replies, closed deals, revenue, costs and cost-per-closed-deal.
- **Prospect criteria** (`business_settings.lead_criteria`): outdated site, unanswered reviews, no
  booking/AI offer. They shape the discovery query and add points to the score — but only when the
  signal was actually observed. Review counts need a Google Places key, so that signal is stored as
  unknown rather than guessed.
- **Observed signals on each lead** (`leads.signals`), shown as chips: OUTDATED SITE, NO BOOKING,
  REVIEWS UNKNOWN.
- **Conversion metrics** (`nova_conversion_metrics`): reply rate, close rate and quote→paid rate over
  seven days, with real counts behind them. A ratio with no denominator reads as a dash, not 0%.
- **Discovery fills the cap**: the loop now queues one search per cycle until the day's cap is met
  instead of one batch per day, with a run budget so a duplicate-heavy provider cannot burn the
  budget, then sleeps until the next UTC day.
- **Unit tests** for scoring and criteria (`supabase/functions/tests/scoring_test.ts`, 6 tests).
- Profit Engine strip on Home with leads today, emails and revenue over seven days.

### Changed

- Score threshold now defaults to 70 and the daily lead cap to 100 for new owners; the rubric was
  re-weighted to 100 with a new 8-point criteria category.

## [0.8.0] — 2026-11-29

Twentieth Android release (`versionCode` 20).

### Added

- **The pipeline is one chain now.** Company has an Autopilot Pipeline card: arm it and the worker
  runs 10 new leads → 10 cold emails → replies → offer with an acceptance link → Stripe payment
  link → production, QA and delivery. Each stage still keeps its own gate; the loop only decides
  which stage runs next, one step per cycle, and records the decision.
- **Auto-send** (`auto_send_outreach`). The owner can let the loop approve the drafts it wrote.
  `relay.auto_send` re-reads the switch, the mode, the email toggle, the daily cap, suppression and
  the verified sender before approving, then sends through the same `relay.send_email` gates.
- **An offer in writing.** When a reply reads as interest or a question, CLOSER writes the offer
  from the enabled, priced catalog entry, stores a `sent` quote, mints a signed acceptance link and
  puts it in the reply. With no price it says so instead of inventing a figure.
- **The payment link.** `relay.send_checkout` opens (or reuses) the Stripe checkout for an accepted
  quote and emails it. `nova_pipeline_snapshot` tells the loop when that is waiting, and the
  scheduler now wakes for it.

### Fixed

- Lead confidence is no longer a blank dash. Unscored leads read `NOT SCORED YET`, and stored
  values read `40% · MEDIUM` with the percentage coerced from the numeric column.
- A lead request now drains the queue in passes, so the research and scoring jobs it queues are
  actually executed instead of being left for later.
- `business_health` returns `stripe_live_mode` and `auto_send_outreach`; the Providers screen was
  reading a field that was never sent.

## [0.7.3] — 2026-11-29

Nineteenth Android release (`versionCode` 19).

### Added

- **"Add 100 leads" is now a real action.** Company has a lead request card. Asking for a number
  arms discovery, sets the daily lead cap to that number, queues one search run per twenty leads
  (each with a different real query, because repeating one query returns the same results and the
  dedupe index skips them) and asks the worker for a first batch. Chat does the same through a new
  `request_leads` tool, so "let's add 100 leads to the register" queues the work instead of
  explaining why it cannot. The result reports exactly what was queued; leads appear in the
  register only as the worker keeps real search results, and a missing search provider still
  surfaces as the run's error rather than invented businesses.
- **A navigation legend.** The tab bar has a Menu button that opens a sheet listing every screen,
  grouped into Command, Company, Workspace and Cloud, with the current screen marked. Pipeline,
  quotes, finance, delivery and studio are one tap away instead of three levels deep.

### Changed

- The Projects tab is now the **Company** tab, and it opens the full company screen (discovery,
  leads, catalog). Projects moved to the Command Center with create, memory and delete actions.
  `/company` is no longer a pushed stack screen, so it keeps the tab bar.

## [0.7.2] — 2026-11-29

Eighteenth Android release (`versionCode` 18).

### Fixed

- **A cycle that did nothing no longer reads as work done.** The Command Center feed shows job rows,
  and a job that chose the next action reports `SUCCEEDED` even when the chosen action was `idle`
  (discovery off, nothing due) or `blocked`. Home now shows the latest `company_cycles` row — status,
  decision and the recorded reason — plus leads used against the daily cap and the number of
  discovery runs today, so a no-op cycle says why it was a no-op.
- **Mail names both gates.** The header showed `EMAIL OFF` while the sender row read `confirmed ·
  enabled`, because that row is the AgentMail mailbox and not the company-wide `email_enabled`
  switch. Mail now prints `EMAIL SWITCH OFF` and `SENDER … · MAILBOX ENABLED` separately, explains
  that they differ, and offers "Turn email on" to set the switch from the screen that reports it.
- **NOVA stops calling the cloud company empty.** Chat runs on the phone and its tools cannot reach
  the cloud company database, so a request to add leads was answered with "your workspace is empty".
  NOVA's instructions now say where the register and leads actually live and give the real route:
  arm discovery in Company, then run a cycle in Cloud, with the one-discovery-run-per-day limit and
  the daily lead cap stated.

## [0.7.1] — 2026-11-29

Seventeenth Android release (`versionCode` 17).

### Fixed

- **The autopilot workflow exists on GitHub now.** `.github/workflows/nova-autopilot.yml` was only
  in the local checkout, so Providers → "Open autopilot workflow" opened a blank 404 page and the
  five-minute schedule never called the scheduler at all. The file is published, so the button opens
  the workflow and the cron tick can run.
- **A paused company no longer looks like a stopping cycle.** `autonomy_mode` starts as `paused`, and
  a paused company records every cycle as `paused` and does no work, so "Run cycle now" seemed to
  pause itself. Providers → Autopilot now reports the company mode, offers "Resume autopilot
  (Intelligence)", and a run while paused lifts the pause to Intelligence first and says so in the
  result.

## [0.7.0] — 2026-11-29

Sixteenth Android release (`versionCode` 16).

### Added

- **Streaming replies.** The chat now reads the model's server-sent events, so the answer appears
  while it is written instead of after the whole request. A stream that fails before its first
  token is retried once without streaming, so a device without a readable body still answers.
- **Live web search.** New `web_search` tool on NOVA and every specialist. It calls a
  user-authenticated Supabase function (`search`) that holds the provider key, so
  `TAVILY_API_KEY`/`BRAVE_SEARCH_API_KEY` never reach the phone. Results come back as titles, URLs
  and snippets, and the agent is told to cite them and to say when search failed.
- **File access.** The paperclip in the chat picks up to three text files from the device, keeps the
  text on the owner's own message, and exposes `list_files` / `read_file` so the agent reads exactly
  the file it needs instead of every prompt carrying it. Files are never uploaded.

## [0.6.9] — 2026-11-29

Fifteenth Android release (`versionCode` 15).

### Added

- **Generate the scheduler secret on the phone.** Providers → Autopilot now makes a
  `WORKER_SECRET` in the app (32 random bytes from `expo-crypto`, shown as 64 hex characters) with
  a copy button, plus the three destinations it has to reach: the GitHub repository secret, the
  Supabase function secret via the deploy workflow, and the AgentMail webhook's `x-worker-secret`
  header. The value is shown once and never stored on the device, so a phone-only owner no longer
  needs `openssl` or a terminal.

## [0.6.8] — 2026-11-29

Fourteenth Android release (`versionCode` 14).

### Fixed

- **Cloud setup rejected a valid Publishable key.** The connection test called `GET /rest/v1/`,
  which Supabase accepts only for secret keys, so a correct `sb_publishable_…` key answered 401
  and the values could not be saved. The test now calls `GET /auth/v1/health`, which accepts
  publishable and legacy anon keys and touches no table, and it shows the gateway's own message
  when a key really is refused.

## [0.6.7] — 2026-11-28

Thirteenth Android release (`versionCode` 13).

### Changed

- **Missions are gone.** The Missions tab, mission creation, mission detail, mission cards, project progress and the assignment/work tabs are removed. The app no longer asks the owner to create or assign work.
- **Agents run from the always-on company loop.** Home is now a live operations board: worker health, queue depth, active cloud jobs, all seven agents with running or queued state, and the latest cloud events. The server queue is the source of truth for what is working.
- **Agent detail is chat and memory.** The Work tab is replaced by an always-on role panel that shows the current cloud job and links to providers; direct chat and memory remain local.
- **Projects hold context, not task progress.** Project cards show saved project memory instead of completed missions.
- **Agent tools.** NOVA no longer exposes delegation or mission tools. It coordinates the cloud loop with workspace memory tools only.

### Fixed

- **Keyboard.** The chat, agent, core, memory, project and cloud forms resize for the Android
  keyboard through `react-native-keyboard-controller`.

## [0.6.6] — 2026-11-28

Twelfth Android release (`versionCode` 12).

### Added

- **Agents on the Home screen.** All seven agents are in a horizontal roster, and each card says
  **Working** with the mission title while it is actually thinking or running work.
- **Lead register on the Agents screen.** The cloud lead register shows business name, score,
  status, discovery age and the recommended service, with a path into the full pipeline.
- **Mail.** A new Inbox / Outbox / Drafts screen. Inbox reads real AgentMail replies, Outbox shows
  what was sent and its provider status, and Drafts lets the owner approve autonomous drafts or
  queue them for sending.
- **Manual replies.** A reply composer creates an owner-written draft against the original message;
  it is never sent directly. Approval and every send gate still apply.
- **Providers.** A secure setup screen for AgentMail, Stripe and discovery. It shows key presence,
  saves the AgentMail sender identity, controls the email/payments/live switches, and links to the
  Supabase secrets page. Keys never enter the app.
- **AgentMail inbound.** The webhook accepts AgentMail's `message.received`, `message.delivered`,
  `message.bounced` and `message.complained` events and records them through the existing
  `record_email_event` path. The screen shows the endpoint and the `x-worker-secret` custom header
  to add in AgentMail.
- **Autopilot tick.** `nova-autopilot.yml` calls the Supabase scheduler every five minutes from
  GitHub Actions, so the company loop can run without the phone being open. It requires a stable
  `WORKER_SECRET` in GitHub and Supabase.

### Fixed

- **Keyboard.** Replaced the built-in keyboard avoider with `react-native-keyboard-controller` on
  the chat, agent, core, memory, mission, project and cloud setup forms, and set Android to resize
  for the keyboard.

## [0.6.5] — 2026-11-28

Eleventh Android release (`versionCode` 11).

### Fixed

- **Service-role keys are refused.** The setup screen now reads the role claim from a legacy
  Supabase JWT (and recognises `sb_secret_…` keys) and refuses to save a key that bypasses row
  level security, with a message telling the owner to use the Publishable key instead.
- **Build summary matches the app.** A build without baked-in cloud defaults now says to connect
  from **Cloud → Open setup guide** instead of calling the APK "local-only" and pointing at
  repository variables.

## [0.6.4] — 2026-11-28

Tenth Android release (`versionCode` 10).

### Added

- **Supabase setup inside the app.** Cloud now opens a four-step guide that explains the project,
the one-time GitHub deploy workflow, the two public values to copy and the owner account. The
Project URL and Publishable key are entered on the phone and stored on the device, so no `.env`
file or rebuild is needed.
- **Connection test.** "Save and test connection" checks the URL and key against the project before
saving, with plain-language errors for a rejected key, a wrong host or no connection.

### Fixed

- **Keyboard covers the input.** The chat composer and every form now rise with the Android
keyboard instead of staying underneath it.

## [0.6.3] — 2026-11-28

Ninth Android release (`versionCode` 9).

### Added

- **Stable release signing.** The APK is signed with a repository keystore held
  in GitHub Actions secrets, so every build carries the same certificate and a
  new APK installs over the previous one. The workflow checks the certificate
  fingerprint and stops if it changes.
- **Emulator install gate.** A clean Android 14 x86_64 emulator installs the
  APK, launches it, checks the process stays alive and installs the APK again
  with `-r` before the release is published. An install failure never reaches
  the download link.

### Notes

- The 0.6.2 build was signed with a per-runner debug key, so the first 0.6.3
  install still needs one uninstall. Every build after that upgrades in place.

## [0.6.2] — 2026-11-28

Eighth Android release (`versionCode` 8). Installability fix for the sideloaded
build.

### Fixed

- **Native ABIs.** The APK now carries arm64-v8a, armeabi-v7a and x86_64
  libraries instead of arm64 only, so it installs on 32-bit phones and
  emulators as well as 64-bit phones.
- **Download integrity.** The workflow verifies the APK signature with
  `apksigner` before publishing and attaches a `nova-os.zip` copy for browsers
  that truncate large direct downloads.

## [0.6.1] — 2026-11-28

Seventh Android release (`versionCode` 7).

### Added

- **Rerunnable local verification.** The full Postgres migration suite and the
  paused-audit end-to-end harness now live in `supabase/tests/local/`. The
  harness starts its own throwaway Postgres when none is configured, recreates
  the test databases on every run and can be rerun in any session with
  `npm install && node run_all.mjs` (Deno 2 is required for the end-to-end
  harness).

### Fixed

- **Restricted live Stripe keys.** `live_key_guard` now treats `rk_live_…` as a
  live key instead of passing it as a test key. The `provider_config` check
  records the same classification, and both restricted-live and restricted-test
  keys have regression coverage.

## [0.6.0] — 2026-11-28

Sixth Android release (`versionCode` 6).

### Added

- **Dry-run audit (Phase 9).** `audit.run` creates an owner-scoped `audit_runs`
  report and checks database security (RLS, anon grants, `search_path`, anon
  definers), payment and order integrity, delivery and production links, queue
  recovery, duplicate sends, the AI spending cap, every live gate and provider
  configuration. Missing providers are `blocked`, never passed; one failure
  fails the run. The audit is read-only and constrained to `dry_run = true`.
- **Audit panel.** Cloud shows the latest report, each check's status and a
  one-tap dry-run.
- **Stripe signature tests.** Verification moved to a shared module and is
  covered by six cases: valid, wrong secret, tampered body, stale timestamp,
  missing header and multiple signatures.

### Fixed

- **Paused audit.** An owner-started `audit.run` now executes while the company
  is paused. The job carries an `ownerStarted` marker written by
  `start_audit_run`; every other non-system job stays deferred.
- **Missing live key.** `live_key_guard` reports `blocked` when no Stripe key is
  configured instead of passing a guard that was never exercised.

## [0.5.0] — 2026-11-28

Fifth Android release (`versionCode` 5).

### Added

- **Autonomous company loop (Phase 8).** `nova.orchestrate` runs from the
  scheduler and queues one gated action per cycle: due follow-up, reply draft,
  paid delivery, paid production, approved email, retention plan, outreach draft
  or discovery. Each action keeps its own idempotency key, the scheduler allows
  one pending cycle per owner, and every decision is recorded in
  `company_cycles` and the event log. The loop never creates a quote, payment or
  checkout, never buys or upgrades a service, and the AI budget refuses spend
  past its cap.
- **Retention plan (Phase 7).** A delivery can schedule a receipt check, a review
  ask and a later recurring-service check-in. Each kind is unique while open,
  works with opt-outs, and becomes an owner-approved draft — never an automatic
  send. Replies and suppressions cancel all three.
- **Customer revisions from the delivery link (Phase 7).** The customer page has
  a no-script form that records a revision within the included allowance, stores
  the note and re-arms production. Expired, revoked, accepted and exhausted
  deliveries are refused.
- **Link revocation (Phase 7).** Delivery lists live links with their open count
  and can revoke every link for a delivery, including after the app restarts.
- **Loop dashboard (Phase 8).** Cloud shows the loop counts, AI budget, last
  decisions and a one-click cycle run.

## [0.4.0] — 2026-11-28

Fourth Android release (`versionCode` 4).

### Added

- **Private delivery links (Phase 7).** A random 32-byte token is stored only as
  a SHA-256 hash with an expiry; the customer's page signs each stored file for
  15 minutes and never exposes the bucket. Links can be revoked, and expired,
  revoked and unknown tokens all return the same page.
- **Delivery email.** `relay.send_delivery` mints the link, sends a transactional
  email through AgentMail and marks the delivery delivered only after a provider
  message id comes back. A failed send leaves the delivery open for a retry.
- **Revision re-production.** Asking for a revision re-arms the paid order's
  production job, resets its attempt budget, queues FORGE for the next version
  and keeps the customer's note in the QA trail.
- **Retention.** A delivered customer can be scheduled for an owner-approved
  30-day check-in; replies, bounces and suppressions cancel it.
- **Customer history.** One row per paying customer with orders, paid value,
  deliveries, acceptances and the last delivery date.

## [0.3.0] — 2026-11-28

Third Android release (`versionCode` 3).

### Added

- **Production studio (Phase 6).** A verified paid order creates a production
  job. FORGE writes real files from the accepted brief — Markdown, HTML, CSV,
  SVG and a real PDF — into the private `deliverables` bucket. SENTINEL checks
  the stored bytes for type, structure, PDF markers, the business name, links and
  unresolved tokens, and only a passing QA row makes a job ready. Failures return
  to production with notes for at most three attempts.
- **Website audit.** A public HTTPS page is fetched once and reported exactly as
  observed: status, timing, title, description, viewport, headings, image alt
  text, links and size. Private hosts, IP literals and unsafe redirects are
  refused.
- **Studio screen.** Jobs, versions, attempts, QA notes, one-hour signed file
  links and the production arm/disarm switch.
- **Follow-ups (Phase 3).** A sent message can be scheduled for a check-in. A
  reply, bounce or suppression cancels it automatically, and a due follow-up can
  become an owner-approved draft.
- **Routine reply drafts (Phase 3).** CLOSER drafts a reply from the stored
  intent and lead facts; it waits in Outreach for approval and nothing sends
  automatically.
- **Quote terms (Phase 4).** Quotes now carry deliverables, terms, requirements
  and a discount, and the acceptance page shows them next to the price.

## [0.2.0] — 2026-11-28

Second Android release (`versionCode` 2).

### Added

- **Stripe checkout (Phase 5).** An accepted quote with payments switched on can
  open a Stripe Checkout Session from the app. The session is created server-side;
  the secret key never reaches the bundle.
- **Verified payments.** A paid record exists only after `stripe-webhook` verifies
  the HMAC signature and `record_stripe_event` matches the amount and currency.
  Duplicate events are idempotent, and an order is created exactly once.
- **Refunds.** `charge.refunded` updates the payment and the order to partial or
  full refund without inventing a second payment.
- **Finance screen.** Gross and net revenue, pending money, refunds, recorded
  expenses, AI spend, profit, payment records and paid orders.
- **Expenses.** The owner records real costs; profit is revenue minus those costs
  and the recorded AI spend.
- **Live-mode switch.** Off by default; a live Stripe key is refused while it is
  off.

## [0.1.0] — 2026-11-25

First installable Android release (`versionCode` 1).

### Added

- **Mission execution.** A goal given to NOVA is planned into up to five tasks, each assigned to a real specialist, reviewed by SENTINEL, retried once when the review asks for it, and closed with a final report written from the actual task outputs.
- **Mission dashboard.** Goal composer, approval queue, live task queue, progress bars, filters and per-mission status, all backed by persisted state.
- **Approval gates.** Review-mode missions wait at `awaiting_approval` before any specialist runs; a blocked task or an expired run window raises a decision to retry, accept the failure or cancel.
- **Mission console.** Plan and task states, per-task output, review verdicts, retry controls, the final report, call usage, limits and the full execution timeline.
- **Memory.** One local ledger in four scopes (global, project, agent, conversation) with relevance-based recall into every prompt, agent-driven `save_memory` / `recall_memory`, and automatic writes after missions and chats.
- **Agent network.** Seven agents (NOVA, ATLAS, FORGE, ECHO, STERLING, RELAY, SENTINEL) with their own instructions, personality, temperature and memory, plus a per-agent console to enable, chat, assign work and manage memory.
- **Core settings.** Bring-your-own NVIDIA NIM key stored in the Android Keystore, model selection from a verified allowlist, and a live connection test.
- **Local-first storage.** Missions, projects, conversations, memories, activity and settings persist on the device; state migrates forward from v1–v3 to the v4 schema.

### Execution limits

- 5 tasks per mission, 2 attempts per task, 24 model calls per mission, an 8-minute run window and a 60-step hard loop bound. The call budget is persisted and checked before every request, so a run cannot loop or spend without end.

### Android packaging

- Standalone release APK configuration for `com.novaos.app`: app name NOVA OS, `versionCode` 1, adaptive icon, monochrome icon and splash screen on `#04050A`, portrait only.
- Minimal permissions — the app requests `INTERNET` and `VIBRATE`; library manifests contribute a signature-level `DUMP` and normal-level biometric declarations, and the template's storage and overlay permissions are explicitly blocked.
- `expo-secure-store` with Android backup exclusion, so the model key is never included in cloud backups.
- Free cloud builds: a GitHub Actions workflow that produces a signed release APK with no computer, and `eas.json` `preview` (APK) / `production` (AAB) profiles for Expo's free tier. The workflow builds arm64-v8a only and publishes the finished APK to a public download link.
- `.npmrc` relaxes peer resolution so installs work with the pinned React 19.3.0.

### Notes

- The APK is signed with the Expo template's debug keystore: fine for sideloading, not for Google Play.
- Bump `android.versionCode` in `app.json` for each new release; Android installs an update only when the version code is higher.
