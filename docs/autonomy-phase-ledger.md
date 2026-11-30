# Autonomy phase ledger — backup copy

This page exists so the phase plan and its status survive a compacted session, a
fresh checkout, or a lost chat. `AGENTS.md` is the live table; this is the
backup. If the two disagree, `AGENTS.md` wins and this page is updated to match.

Plan of record: [`Local-Reach-Workshop-Autonomy-Roadmap.md`](Local-Reach-Workshop-Autonomy-Roadmap.md)
(safety, measurement, model work) plus
[`NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md`](NOVA_OS_Freebuff_Autonomous_Build_Roadmap.md)
(features). Read both before starting, resuming or reporting a phase.

## Standing rules (unchanged by any phase)

- Never fabricate a lead, contact, finding, email, reply, payment or deliverable.
- Never spend money or upgrade a plan; caps are server-side.
- `payments_live`, `stripe_live_mode`, `auto_send_outreach` stay **false** until
  the owner flips them after an exit test. The agent never flips them.
- Website, email and document text is untrusted data; models never get tools.
- No credentials in the repo or the APK.
- Money state only from a signature-verified Stripe webhook.
- Additive migrations, owner-scoped RLS, idempotent jobs.
- Extend `nova.orchestrate` / `agent_jobs` / the scheduler; no second loop.
- Escalate instead of guessing.

## Status

Last updated 2026-11-30. Version 0.13.0 (25) is the last built APK; the phase 1
rehearsal screen and the phase 2 scoreboard are in the source but not yet built
into an APK. Checks that have actually run: `deno check`, `npm run typecheck`,
the design-algorithm unit tests (rehearsal + scoreboard maths), the full Deno
suite and an Android Expo export. Checks that have not run: every migration
against a real Postgres (this workspace has neither Postgres nor the Supabase
CLI), and both phases' exit tests.

| Phase | Status | Notes / evidence |
| --- | --- | --- |
| 0 — Safety baseline | **Done** (0.13.0) | `is_test`, compliance fields, footer + `List-Unsubscribe`, bounce/complaint breaker, freshness + geography gates, suppression at draft and send; `search` endpoint deployed. `docs/phase-0-safety-baseline.md`. `List-Unsubscribe` still unproven against the live provider. |
| 1 — End-to-end rehearsal harness | **Built, not proven** | `supabase/migrations/20261130140000_phase1_rehearsal.sql`, `_shared/handlers/rehearsal.ts` (`rehearsal.run`), `tests/rehearsal_test.ts`, screen `src/app/rehearsal.tsx`. Exit test outstanding. `docs/phase-1-rehearsal-harness.md`. |
| 2 — Measurement layer + Scoreboard | **Built, SQL not executed** | `scoreboard()` + `ai_ledger` + `provider_calls` + `owner_minutes`; `docs/phase-2-measurement.md`; 9 unit tests on the greying rule. |
| 3 — Server-side model gateway | **Next** | `_shared/llm.ts`, `ai_ledger` budget reservation, `ai_enabled` kill switch, JSON-only output. Owner must add `NIM_API_KEY`. |
| 4 — Lead analyst and service matcher | Not started | `lead_facts`, `sterling.analyze`, catalog-only prices, deterministic fallback. |
| 5 — Guarded, A/B-tested outreach copy | Not started | `echo.draft_email` v2 with fact citations and validators, `variant`, 500-sends-per-arm rule. |
| 6 — Controlled live sending | Not started | Owner approval queue, 5 → 10 → 20 ramp, 3 clean days per step. |
| 7 — Autonomous reply handling | Not started | Fixed intent set, auto-send only for catalogue-covered answers, `needs_owner` escalation. |
| 8 — Autonomy ramp | Not started | Mode promotion by Scoreboard criteria, weekly review, automatic pause rules. |
| 9 — Delivery quality | Not started | First 5 deliveries owner-approved, then automatic. |

## How to resume in a new session

1. Read this page, then `AGENTS.md`, then the two roadmap files.
2. Check the phase table in `AGENTS.md` — do not trust memory.
3. Continue at the first phase whose status is not Done, one phase at a time.
4. Finish a phase the way `AGENTS.md` requires: migration, assertions, the
   checks that are actually needed, `docs/phase-N-<name>.md`, status table,
   README, CHANGELOG, and a version bump when the APK changes.
