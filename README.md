# NOVA OS

A native Android AI-agent operating system, built with **React Native + Expo + TypeScript + Expo Router**.

NOVA is the central intelligence. Around it sit six specialists: **ATLAS** (research & analysis), **FORGE** (engineering), **ECHO** (marketing & content), **STERLING** (business strategy), **RELAY** (operations) and **SENTINEL** (quality & safety).

> **Current status: Phase Nine — always-on company loop.**
> NOVA runs the company from a server-side queue. It watches the business, chooses the next useful action, gives it to the right specialist and reports what actually came back. There is no mission to create or assign: the autopilot tick calls the queue every five minutes, so the agents keep working while the phone is closed. Direct chat, project context and memory stay available on the phone. Nothing is scripted: with no API key the app says the core is offline instead of inventing an answer.
>
> **Cloud foundation:** discovery, outreach, quotes, Stripe checkout and verified payments, the reply pipeline, delivery tracking and the autonomous loop are built and checked against a local Postgres. A read-only dry-run audit checks RLS, grants, payment and delivery integrity, recovery, spending and every live gate, and stores pass/fail/blocked evidence. A Supabase project is connected and deployed: its migrations are applied and nine edge functions answered `/health` with `ok: true`. Nothing has been emailed, charged or delivered, and no draft or analysis has used a model because `NIM_API_KEY` is the owner's to add. No Stripe key is configured, so no Checkout Session has ever been created by this build.

---

## What works today

- Native Android app (Expo Router, five-tab navigation, dark futuristic UI).
- **Seven agents**, each with its own role, system instructions, personality, temperature, tool set and memory.
- **Always-on operations board on Home**: worker health, queue depth, active cloud jobs, all seven agents with running or queued state, and the latest cloud events.
- **Agent management console** per agent: enable/disable switch, direct chat, always-on cloud status and memory controls. No assignment form, no mission work tab.
- **Persistent memory** in four scopes: global, project, agent and conversation.
  - Relevant memories are recalled into the prompt on every turn; pinned memories are always included.
  - Agents can save and search memory themselves with `save_memory` and `recall_memory`.
  - Every substantive chat exchange is recorded as a conversation memory.
- **Memory screen**: search, filter by scope, add, edit, pin and delete anything that was saved.
- **Cloud queue**: the server worker claims real jobs, retries failures and checkpoints progress. The autopilot tick keeps it moving every five minutes from GitHub Actions.
- **Provider setup**: AgentMail, Stripe and discovery keys live in Supabase secrets; the app only shows presence and controls the live gates.
- **Core settings**: bring-your-own NVIDIA NIM key in the device keystore, model selector, live connection test.
- **Local-first persistence** for projects, conversations, memories, activity and settings; data survives restarts and older state is migrated forward.

## Connect the model

1. Create a free key at **https://build.nvidia.com/settings/api-keys**.
2. In the app open **System → Core** (or tap the avatar on Chat).
3. Paste the key, save, then tap **Test**.

The key is stored with `expo-secure-store` (Android Keystore) and sent only to `integrate.api.nvidia.com` as a Bearer token. It is never committed, bundled or written to the workspace database.

Available models (verified live on the NIM endpoint, all with tool calling):

| Model | Use |
| --- | --- |
| `nvidia/nemotron-3.5-lightning-30b-a3b` | Default: fast, agentic, tool calling |
| `nvidia/nemotron-3.5-bolt-e4b` | Compact tool calling |
| `nvidia/nemotron-3-ultra-550b-a55b` | Deep reasoning, slower |
| `z-ai/glm-5.3-flash` | Fast general model |

The free developer tier is rate limited to roughly 40 requests per minute. A cloud cycle costs several requests: NOVA selects the action, the specialist works, the result is stored.

## How memory works

Memory is one local ledger (`MemoryRecord[]`), not a per-agent note pile. Each record has:

| Field | Meaning |
| --- | --- |
| `scope` | `global`, `project`, `agent` or `conversation` |
| `kind` | `fact`, `preference`, `decision`, `summary` or `note` |
| `source` | Who wrote it: you, an agent, NOVA or a chat |
| `agentId` / `projectId` | The agent or project the memory belongs to |
| `pinned` | Always included in prompts when true |
| `createdAt` / `updatedAt` | Real timestamps, shown in the UI |

**Recall** happens in `src/lib/memory.ts`: token overlap with the current message, plus bonuses for the active agent, the linked project, preferences and decisions, pinned entries, and recency. The top matches (bounded to ~2.4k characters) are inserted into the system prompt with their scope labels. With no query, pinned and recent memories are used. Agents can also search explicitly through the `recall_memory` tool.

**Writes** happen from three real sources:

1. You, on the Memory screen or an agent's overview.
2. Agents, through `save_memory` while working.
3. The runtime, after each substantive chat exchange (conversation memory).

Duplicate text in the same scope and owner refreshes the existing record instead of adding another. The ledger keeps 600 records and prunes the oldest **unpinned** ones, so pinned knowledge is never silently dropped. Deleting a project promotes its project memories to global rather than losing them.

### Storage

Memory lives in **AsyncStorage on the phone**, the same durable store used for projects and chat history. It is written on every change and survives closing the app, rebooting and reinstalling only if the OS keeps app data. It is not in-memory state and does not reset when the app closes.

Cloud or GitHub-backed storage was deliberately not used: every option would need an account, an API key or a token shipped inside the app, which contradicts the no-secrets rule and would expose private memory to a third party. Recall is local, free and works offline. The cost is that memory is per-device — moving phones means exporting it, which is not implemented yet.

## How the always-on loop works

The cloud queue is the source of truth for what the company is doing.

1. **Tick.** `nova-autopilot.yml` calls the Supabase scheduler every five minutes, and **Run now** on Home triggers the same cycle from the phone.
2. **Choose.** NOVA reads company state and queues the next useful action: discovery, research, scoring, drafting, operations or a quality check.
3. **Work.** The worker claims the job, runs the mapped specialist with its own instructions and memory, and records the result. Failures retry with checkpoints; jobs never disappear silently.
4. **Report.** Home shows the active jobs, queue depth, worker health and the latest cloud events. The Agents screen shows which specialist is running or queued.

There is no mission record, no plan approval step and no user-assigned task. The loop is bounded by the server's spending and live gates, not by a phone screen being open.

## What is not implemented yet

- Web browsing, file access and code execution tools for agents (they reason from model knowledge and stored memory).
- Streaming replies; calls are non-streaming for reliability on mobile networks.
- Parallel cloud jobs: the worker drains the queue in order so costs and provider rate limits stay predictable.
- Multi-device memory sync. Phase 1 adds optional owner accounts and a cloud queue, but the local ledger is not mirrored automatically.
- Live email and live payments. Both have their backend and screens, but they ship switched off and no provider key is configured in this environment, so nothing has been sent or charged. Stripe test-mode checkout is implemented; with no Stripe key, no Checkout Session has been created by this build and no webhook has been received.
- Automatic production. Delivery tracking records the work and the link to it, but no tool generates the deliverable and nothing is sent to a customer automatically.
- Inbox sync beyond the scheduled poll: replies arrive by webhook and `closer.check_inbox` polls every ten minutes, but only a reply whose `in_reply_to` matches a stored `provider_message_id` is attached; an unmatched message is counted and left alone.
- Memory export/import.

## Run it

```bash
npm install
npx expo start
```

Scan the QR code with **Expo Go** (Android), or run `npx expo start --tunnel`.

Useful checks:

```bash
npm run typecheck                     # TypeScript, no errors allowed
npx expo-doctor                       # dependency / config health
npx expo export --platform android    # proves the Android JS bundle builds

# Database suites: every migration into a fresh Postgres, plus the paused audit
cd supabase/tests/local && npm install && node run_all.mjs && cd ../../..
```

The database harness starts its own throwaway Postgres when no server is
configured, applies all migrations to freshly created databases named
`nova_test` and `nova_audit_paused`, and never touches a Supabase project.

## Build the APK and install it on your phone

No computer is required. The repository carries a free cloud build (`.github/workflows/android-apk.yml`) that produces a signed release APK on GitHub's servers, and `eas.json` for Expo's own free tier.

### Option A — GitHub Actions (free, phone only)

1. Open the repository on **github.com** in your phone's browser and sign in.
2. Tap **Actions** → **Build Android APK** → **Run workflow** → **Run workflow**.
3. Wait roughly 10–20 minutes for the run to finish with a green tick.
4. Open that run and download the **nova-os-apk** artifact.
5. Unzip the download with the Files app or ZArchiver — it contains `nova-os.apk`.
6. Tap the APK. Android asks once for permission to install unknown apps: allow it for the app you opened the file from, then tap **Install**.

Builds are signed with a repository keystore stored in GitHub Actions secrets, so the certificate is the same on every run and a newer APK installs straight over an older one. The one exception is the debug-signed 0.6.2 build: uninstall it once. The workflow also installs, launches and replaces the APK on a clean Android 14 emulator before publishing; a package that cannot install is never released. The universal APK is about 72 MB; if a phone browser leaves you with an invalid package, download `nova-os.zip` from the same release instead, extract it and install the APK inside.

### Option B — EAS Build (Expo's free tier)

```bash
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
```

`preview` produces an installable APK (`"buildType": "apk"`); `production` produces an `.aab` for Google Play. EAS generates and stores the Android keystore on the first build and prints a download link and QR code when the build finishes. Both options are free for personal use — queued builds on EAS can take a while, GitHub Actions builds start immediately.

### What the configuration sets

| Setting | Value |
| --- | --- |
| App name | NOVA OS |
| Package | `com.novaos.app` |
| Version / code | `0.16.0` / `28` (`versionCode` in `app.json`) |
| Permissions | `INTERNET`, `VIBRATE` — nothing else is requested |
| Icon | 512×512 (above every Android density bucket), plus adaptive foreground and monochrome layers on `#04050A` |
| Splash | Generated mark on `#04050A`, 220 px wide, dark mode identical |
| Secure storage | `expo-secure-store`, Android Keystore, excluded from cloud backup |
| Signing | Stable repository keystore from GitHub Actions secrets (sideloading only, not Play Store) |

The APK is self-contained: the JavaScript bundle and fonts are inside it, so it runs without Metro. Only model requests need a connection.

### Release signing

The release build reads its keystore from repository secrets: `ANDROID_KEYSTORE_BASE64` (a base64 PKCS#12 file), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, and `ANDROID_SIGNING_CERT_SHA256`, the expected certificate fingerprint. `scripts/configure-android-signing.mjs` points the generated Gradle release build at that keystore, and the workflow refuses to publish an APK whose certificate does not match the fingerprint. Rotating the key means replacing all five secrets; the first APK from a new key needs one uninstall.

Bump `android.versionCode` in `app.json` before each new release you hand out; Android installs an update only when the version code is higher.

## Project structure

```
src/
  app/                    Expo Router routes
    (tabs)/               Home · Chat · Agents · Projects · System
    agent/[id].tsx        Agent console (overview · chat)
    memory.tsx            Memory ledger: search, add, edit, pin, delete
    core.tsx              Model key, model choice, connection test
    project-new.tsx       Project creation modal
  components/
    ui/                   AppText, Panel, Screen, NeonButton, Chip, FormField…
    nova/                 NovaOrb, AgentCard, MessageBubble, Composer…
    navigation/           NovaTabBar (custom five-module tab bar)
  data/agents.ts          Agent roster: prompts, personality, tools, temperature
  lib/model/
    client.ts             NVIDIA NIM OpenAI-compatible client + typed errors
    models.ts             Verified model allowlist
    secure-key.ts         Keystore-backed API key storage
    tools.ts              Tool schemas (workspace, memory, recall)
  lib/agent-work.ts       Maps cloud job kinds to agents for live status
  lib/memory.ts           Tokenizer, relevance scoring, prompt formatting, search
  lib/storage.ts          AsyncStorage v4 state with v1/v2/v3 migration
  store/nova-store.tsx    Workspace state and the memory ledger
  store/agent-runtime.tsx Model calls, tools, memory writes
  types/nova.ts           Domain types
```

## How a chat works

1. You message NOVA or any specialist from Chat or its agent screen.
2. The agent receives its system prompt, project context and recalled memory, with the workspace and memory tools available.
3. The model returns a real answer or a local tool call; tool results are executed against the real workspace.
4. The reply, tool steps and conversation memory are persisted on the device.

Every step above is a real request. Failures (invalid key, rate limit, retired model, disabled agent) surface as explicit messages and never produce a fabricated result. Chat does not create assignments; continuous work belongs to the cloud queue.

## Security

- No API keys in the repository, the bundle or the chat.
- The key lives in the platform keystore and is used only for provider requests.
- Memories and conversations stay on the phone; the only outbound data is the prompt sent to NVIDIA for the current turn.
- Model output is advice, not verified fact.
- **System → Reset local workspace** wipes projects, conversations and memories (the stored key is kept until you remove it in Core settings).

## Cloud foundation (Phase 1)

The app still works entirely on the phone with no account. Connecting a Supabase project adds the parts that cannot live on a phone: a persistent job queue that survives the app being closed, a worker and scheduler that run server-side, company memory, and the CRM tables later phases build on.

- `supabase/migrations/` — schema, row level security, queue RPCs.
- `supabase/functions/worker` — claims and runs jobs, with retries, checkpoints and recovery.
- `supabase/functions/scheduler` — cron entry point that enqueues the recovery sweep and drains the queue.
- `src/app/cloud.tsx` — the control surface: sign in, health, queue, worker controls, company mode.

### Connect Supabase from the app

The APK does not need a `.env` file for cloud. Open **Cloud → Open setup guide**:

1. Create or pick a project at supabase.com.
2. Run **Actions → Deploy Supabase backend** in GitHub. The workflow needs three repository
   secrets (`SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`) and applies
   every migration and deploys the functions.
3. Paste the **Project URL** and **Publishable key** from the Supabase Connect panel into the app.
   The guide tests them before saving; they stay on the device.
4. Create the owner account on the Cloud screen.

A build can still ship defaults from `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`
(GitHub Actions variables `SUPABASE_URL` / `SUPABASE_ANON_KEY`), but the in-app connection overrides
them. Setup steps, what is enforced, and known limits are in
[`docs/phase-1-cloud-foundation.md`](docs/phase-1-cloud-foundation.md).

Later cloud phases, each with its own evidence and limits:

- [`docs/phase-2-and-3.md`](docs/phase-2-and-3.md) — discovery, scoring, outreach drafts and the send gates.
- [`docs/phase-4-quotes.md`](docs/phase-4-quotes.md) — quotes, signed acceptance links and payment records.
- [`docs/phase-5-stripe.md`](docs/phase-5-stripe.md) — Stripe checkout, signed webhooks, verified payments, orders and the finance summary.
- [`docs/phase-5-pipeline.md`](docs/phase-5-pipeline.md) — reply capture, suppression, the deal pipeline and the ready-to-draft query.
- [`docs/phase-6-production.md`](docs/phase-6-production.md) — delivery tracking, evidence, acceptance and bounded revisions.
- [`docs/phase-6-studio.md`](docs/phase-6-studio.md) — production jobs, real generated files, storage, SENTINEL QA and bounded retries.
- [`docs/phase-7-delivery.md`](docs/phase-7-delivery.md) — private expiring links, the delivery email, revision re-production, receipt/review/recurring retention, customer revisions from the link, revocation and customer history.
- [`docs/phase-8-autonomy.md`](docs/phase-8-autonomy.md) — the scheduler-driven company loop, its one-action cycles, checkpoints and spending cap.
- [`docs/phase-9-audit.md`](docs/phase-9-audit.md) — the read-only dry-run audit, its security and integrity checks, local evidence and the live configuration still missing.

The uploaded build plan is archived at [`docs/NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md`](docs/NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md). [`AGENTS.md`](AGENTS.md) records which roadmap phase is complete and the rules every phase follows.

### Quotes, acceptance and payment records (Phase 4)

The owner writes a quote and the amount; NOVA never guesses a price. `send_quote`
releases it, and the acceptance link carries an HMAC over the quote id and an
expiry, signed server-side with `QUOTE_LINK_SECRET` (falling back to
`WORKER_SECRET`). `accept_quote` is service-role only and requires a sent,
unexpired quote. Only after that can `create_payment_intent` record an amount
owed — and only when payments are switched live. A record starts as
`requires_payment`; `succeeded` is refused without a provider reference. There
is no charge call in the codebase.

### Stripe checkout and verified payments (Phase 5)

An accepted quote is the only thing that can start a checkout, and the owner's
payments switch has to be on. `payments` creates a Stripe Checkout Session from
the quote's own amount and title, and stores only the session id and its `https`
URL. The app never receives `STRIPE_SECRET_KEY`.

A payment is recorded as paid only by `stripe-webhook`, and only after the
request passes an HMAC-SHA256 check against `STRIPE_WEBHOOK_SECRET` with a
five-minute tolerance. `record_stripe_event` deduplicates by Stripe event id,
matches our own payment record, verifies the amount and currency, and creates
the order exactly once. A mismatch, a forged signature or a refund for an unpaid
record is recorded as evidence and changes nothing. `charge.refunded` updates the
payment and the order instead of inventing a new one.

Live mode is a second switch (`stripe_live_mode`, off by default). A live key
with live mode off is refused, as is a key that is not a Stripe secret key.
**Finance** shows gross and net revenue, pending money, refunds, recorded
expenses, AI spend and profit from stored rows only. Delivery cannot start for a
quote whose recorded payment was refunded.

### Replies, suppression and the pipeline (Phase 5)

Provider webhooks land in `record_email_event`, which resolves the message from
our own row, appends the event, attaches a deterministic keyword intent and
suppresses the address on an opt-out, bounce or complaint. A reply moves the
message and the deal, and an opt-out closes the deal as `do_not_contact`. The
intent is shown as a hint, not a claim about what the customer meant.

The **Ready to draft** list is decided by the database (`ready_to_draft_leads`),
not by a page of contacts loaded on the phone. It looks at every contact the
owner has, applies the opt-out and suppression rules, skips leads with an open
draft, and returns one address per lead, 100 at a time with a `total_count` for
the whole set. The screen shows "_n_ of _total_" and a button that loads the next
page, so a lower-scored lead is never hidden without saying so.
`ready_to_draft_stats` reports how many are ready and how many are waiting on a
usable address, without loading either list.

### Delivery (Phase 6)

An accepted quote can be opened as a delivery, with a due date taken from its
delivery days and the revision allowance from the service. Marking work
delivered requires an `http(s)` link to the actual artifact; acceptance is the
owner's own action and marks the deal `won`; revision requests are bounded by
the included allowance. When payments are live, delivery cannot start until a
succeeded payment record exists. The app can read deliverables but every
transition goes through a database function.

### Delivery and retention (Phase 7)

A ready production can be delivered as a private, expiring link, optionally by
email. The customer page signs each stored file for 15 minutes; the bucket is
never public. The customer can request a revision from that page without an
account, and the request re-runs production for the next version. Delivery lists
the live links and can revoke a link after the app has been reopened. A delivered
customer gets a receipt check, a review ask and a later recurring-service
check-in; each is a draft for approval and every one is cancelled by a reply or
opt-out. Delivery also shows one history row per paying customer.

### Audit and dry-run (Phase 9)

**Cloud → Audit & dry-run** starts a queued `audit.run`. The database creates one
`audit_runs` row, constrained to `dry_run = true`, and the worker records real
checks: RLS and anon grants, `SECURITY DEFINER` search paths, payment and order
integrity, delivery and production links, queue recovery, duplicate sends, the
AI spending cap, every live gate and provider configuration.

A missing provider is reported as **blocked**, never passed. That includes a
missing Stripe key: `live_key_guard` is `blocked` when there is no key to
classify, because the refusal was not exercised. An owner-started audit still
runs while the company is paused; every other non-system job stays deferred.
One failing check makes the whole run **failed**; only a run with no fail or
blocked check is **passed**. The audit reads only: it sends no email, creates no checkout and
produces no file. A second run cannot pile up while one is queued, and a dead
worker job is closed on the next start. The Stripe webhook's HMAC logic is also
covered by a six-case test: a valid signature passes; a wrong secret, tampered
body, stale timestamp or missing header is rejected.

### Autonomous loop (Phase 8)

`nova.orchestrate` runs from the scheduler, not the phone. Each minute it reads
one owner-scoped snapshot and queues **one** next action: a due follow-up, a
reply draft, a paid delivery, a paid production run, an approved email, a
retention plan, a new outreach draft, or discovery. A repeated tick cannot
duplicate work: every action has an idempotency key, the queue locks jobs, and
only one cycle per owner is pending at a time.

The loop never creates a quote, a payment or a checkout, never buys or upgrades a
service, and cannot spend past `ai_budget_cents`. A closed email or production
switch records a blocked cycle with the reason instead of working around it.
Cloud shows the live counts, the AI budget, the last decisions and a button to
run a cycle now; the company-mode chips pause it.

### Reply inbox and outbound limits (Phase 13)

Replies arrive two ways, and both write through the same `record_email_event`
function: the AgentMail webhook, and the `closer.check_inbox` job the scheduler
queues every ten minutes. The poll only attaches a reply to one of our sends when
the provider's `in_reply_to` matches a stored `provider_message_id`; a message it
cannot match is counted and left alone. It never sends.

Two hard limits stand in front of every send: `daily_email_cap` and
`weekly_email_cap` (rolling seven days, default 100). One server function,
`email_send_allowance`, answers whether the company may send right now; the send
gate and the app's Providers panel both read it. Providers → **Outbound limits and
inbox** shows today's and the week's usage, sets both caps, and queues an inbox
check. Pausing the company, or switching email off, still blocks everything.

Above those, autonomy phase 6 adds a **send ramp**. With `email_ramp_enabled` on,
`email_send_allowance` reports the lower of your daily cap and a step the send
history has earned: 5 a day, 10 after three clean days, 20 after six. A clean day
has a real send, no complaint and under 2% bounces; idle days are skipped, and a
deliverability trip drops the ramp back to 5 by itself. The same rule refuses
`auto_send_outreach` until 50 approved sends and a clean record exist, so a new
company always starts by approving its own mail.

### Compliance baseline (autonomy phase 0)

Nothing cold leaves the building without a footer. `business_settings.sender_name`
and `postal_address` are required by the send gate, and the server appends the
STOP line plus the name and address at send time — a draft never carries them.
Company → **Compliance footer** saves all three fields (sender, address, reply-to)
and says whether cold email may pass.

Three more gates stand in front of a first-touch send: the lead has to be inside
`geography[]` (the United States when no areas are set), its newest evidence has
to be at most seven days old (a stale draft is held and `sentinel.verify_lead` is
re-queued), and the trailing 30-day deliverability has to be clean — any spam
complaint, or a bounce rate over 3% once ten sends are in the window, pauses
every send and records the reason in `email_breaker` and `company_cycles`.

`is_test` on leads, deals, outreach messages and orders keeps rehearsal data out
of every metric and out of the breaker. Sends carry a `List-Unsubscribe` header
when a reply-to address exists. Full detail: `docs/phase-0-safety-baseline.md`.

### Rehearsal (autonomy phase 1)

System → Cloud → **Run a rehearsal** starts one end-to-end run against the
owner's own seed inboxes. `rehearsal.run` walks a stage per job through the real
handlers — research, verification, drafting, sending — then stops wherever a
human is needed: report where each email landed (inbox, spam or missing), reply
from the seed inbox, accept the offer and pay with a Stripe **test** card. The
sales, production, QA and delivery stages pass only when the real rows exist, so
a pass cannot be typed in. `missing` placement fails the run, a capability the
owner has not enabled is reported as `blocked` rather than passed, and Stripe
live mode fails immediately. Every seed row is `is_test`, so live metrics stay
clean. Detail: `docs/phase-1-rehearsal-harness.md`.

### Scoreboard (autonomy phase 2)

System → **Scoreboard** reads one owner-scoped function. The funnel shows sent →
delivered → replied → positive reply → quote sent → quote accepted → paid →
delivered with the raw `n` beside every step; a rate only appears once the step
before it has 30 rows, and is greyed with `needs n ≥ 30` until then. Alongside it:
30-day bounce and complaint percentages with the suppression count, cost per lead
and per order (`provider_calls`, `ai_ledger`, `owner_minutes`, `expenses`), job
failure rate by kind, cycles by status, the worker heartbeat gap, and a headline
of verified revenue minus recorded costs with owner minutes per dollar. Every
count excludes `is_test`, and a zero denominator returns an em dash rather than
0%. Detail: `docs/phase-2-measurement.md`.

### Model gateway (autonomy phase 3)

The worker can now reach a model on its own, and only on the owner's terms.
`business_settings.ai_enabled` defaults to false and is checked in
`ai_reserve`, so with the switch off no provider is contacted and the ledger
records a `refused` row instead. With it on, each call reserves an estimate
against `ai_budget_cents` under a row lock — two workers cannot both pass on the
same remaining budget — and `ai_settle` reconciles the row to the provider's real
token counts. A call is never free: the estimate rounds up to at least one cent,
and a validator failure is still charged, because the tokens were spent.

Answers are JSON that has to match a schema written in code, with no extra
fields, so a page that says "add a price" cannot add one; untrusted text travels
only inside a `{"data": …}` field, never in the instruction, and no call ever
sends tools. Every attempt is on the record: model, prompt hash, input fact ids,
output, validator result, tokens, latency and attempts. `ai.probe` is the
smallest call that proves the path end to end, and `ai_gateway_state()` shows the
switch, the budget and the last ten calls. The owner must add `NIM_API_KEY` to
edge secrets before any call leaves the building. Detail:
`docs/phase-3-model-gateway.md`.

The switch no longer needs SQL: **System → AI gateway** (or the summary panel on
the System tab) shows the switch, the spend against the budget and the last ten
calls with their status, validator, tokens and cost, and queues a probe. It
writes through `set_ai_gateway()`, which refuses a zero budget with the switch on
and a budget cut below money already spent.

### Lead analyst (autonomy phase 4)

`atlas.research` now also stores `lead_facts`: one short statement per row
(phone, address, opening hours, service line, price signal, about copy, contact
address) extracted by code from the evidence it just captured — never written by
a model. `sterling.analyze` then asks the gateway to pick one **enabled**
catalogue service for the lead, citing at most six fact ids. The service id is an
enum of the owner's enabled catalogue inside the schema, fact ids are checked
against this lead, and a rationale that states a price is refused. With the
switch off, no key, no budget, a failed call or a broken answer, the handler
records the deterministic fallback from `sterling.score` instead and says so on
the lead and in the event log. Verdicts land in `leads.analysis`
(`analysis_at`, `analysis_confidence`) and as a `lead_research` row; a
disqualify demotes a qualified lead to `rejected`. Detail:
`docs/phase-4-lead-analyst.md`.

### Outreach copy (autonomy phase 5)

`echo.draft_email` writes one draft per lead in one of two arms, split by a hash
of the lead id. The **template** arm is the phase 3 letter. The **model** arm
asks the gateway for exactly two sentences — an opener and a value sentence —
each citing fact ids this lead actually has; the schema only accepts those ids.
Everything else is written in code: subject, greeting, the catalogue service
line with its price and delivery window, the STOP line and the signature.
`_shared/copy.ts` then refuses a sentence that states a number outside its cited
fact, uses currency, a URL, an email address, a superlative, a guarantee,
urgency, a claim about revenue or reviews without the matching fact, an
instruction or any mention of the model; it caps each sentence at 30 words and
one sentence and only allows names that came from the business, contact, company
or service name. One violation stores the template instead and records why in
`fallback_reason`. `outreach_messages` keeps `variant` and `citations`, and the
Scoreboard's **Copy test** panel shows sent, delivered, replied and positive
replies per arm — counts only, because no winner may be declared under 500 sends
per arm. Follow-ups stay in their arm and are capped at two per thread, with none
after a STOP, a bounce or a negative reply. Detail:
`docs/phase-5-outreach-copy.md`.

### Studio (Phase 6)

A verified paid order creates a production job. When production is armed, the
worker runs `forge.produce`: it writes real files from the accepted brief (HTML,
Markdown, CSV, SVG and a real PDF), uploads them to the private `deliverables`
bucket and hands the job to `sentinel.qa`. SENTINEL opens the stored bytes, checks
type, structure, the business name, PDF markers, links and placeholders, and
only a passing QA row makes the job `READY`. A failure returns the job to
production with the notes, up to the attempt limit; after that it stops at
**needs attention**.

A website audit fetches the lead's public page once over HTTPS (with private and
redirect abuse refused) and reports only what it observed. **Studio** shows jobs,
versions, attempts, QA notes and one-hour signed links to each file. Production
is off by default; an order still creates its job while off, so no paid work is
lost. Files are private and scoped to the owner's folder.

`.github/workflows/supabase-deploy.yml` deploys **every** directory under `supabase/functions` that has an `index.ts`; `_shared` is imported, not deployed on its own. The list is discovered at run time, so a new function is never left out of a deployment.

Only the public anon key reaches the app. The service-role key is read by the edge functions from Supabase secrets and never appears in the bundle, the repository or a log.

## Brand assets

`assets/*.png` are generated, not committed:

```bash
npm run assets
```

`postinstall` runs the generator automatically, so a fresh `npm install` produces the icon, adaptive icon, splash, monochrome and favicon files.
