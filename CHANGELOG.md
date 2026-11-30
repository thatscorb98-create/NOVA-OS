# Changelog

All notable changes to NOVA OS. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow semantic versioning. Every Android build carries the `versionCode` from `app.json`.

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
