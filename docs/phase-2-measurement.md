# Phase 2 (autonomy roadmap) — measurement layer and Scoreboard

Roadmap: [`Local-Reach-Workshop-Autonomy-Roadmap.md`](Local-Reach-Workshop-Autonomy-Roadmap.md),
phase 2.

## What it measures

One owner-scoped read, `scoreboard()` (migration
`20261130150000_phase2_measurement.sql`), returns five blocks:

| Block | Contents |
| --- | --- |
| `funnel` | sent, delivered, replied, positive reply, quote sent, quote accepted, paid, delivered — each with its raw `n` |
| `deliverability` | 30-day bounces and complaints with percentages, and the suppression count |
| `cost` | revenue, refunds, expenses, AI cents, search provider calls, leads, orders, owner minutes, cost per lead, cost per order, revenue per owner hour |
| `health` | cycles by status (7 days), job failure rate by kind (30 days), worker heartbeat gap |
| `headline` | verified revenue − recorded costs, owner minutes, cents per owner minute |

New schema in the same migration: `discovery_runs.provider_calls`,
`orders.owner_minutes`, and the `ai_ledger` table (one row per model call,
`reserved` → `settled`, owner-readable, service-writable). Phase 3 spends against
`ai_ledger`; phase 2 only reports it.

## The rules it enforces

- **`is_test` is excluded everywhere.** Leads, messages, orders and the email
  events joined to them are filtered, so a rehearsal never moves a live number.
- **No invented denominators.** A percentage with a zero denominator is `null`,
  not `0%`, and the screen prints an em dash.
- **Rates need a sample.** Every rate is computed in
  `src/lib/cloud/scoreboard-math.ts` and is withheld (greyed, labelled
  `needs n ≥ 30`) until the step before it has 30 rows. The SQL returns counts
  only, so this rule has one home and is unit-tested.
- **Positive reply is defined, not guessed.** A reply counts as positive only
  when the stored intent is `interested`, `question`, `pricing` or `negotiate`.
  Unsubscribe, complaint and out-of-office never count.
- **Refunds are reported, not netted.** A partial refund has no stored
  per-refund amount, so folding it into revenue would be a guess.
- **Costs are recorded costs only**: owner-entered `expenses` plus `ai_ledger`
  cents. No estimated infrastructure figures are invented.
- **Owner scoping is enforced in the function** (`is_service_request()` or the
  caller's own id), and it is `stable` — it reads nothing it writes.

## Setup

1. Run the migration (the deploy workflow applies it).
2. System → Cloud → **Scoreboard**. It reads on open; **Refresh** re-reads.
3. Record `orders.owner_minutes` and `discovery_runs.provider_calls` as the work
   happens — until then those tiles honestly show zero / an em dash.

## Tests

`supabase/functions/tests/scoreboard_math_test.ts` — 9 tests: the 30-row floor,
the first stage has no rate, under-thirty is withheld, exactly thirty is shown,
rates chain against the previous stage, a zero denominator yields no rate, money
and percent never print a fake zero, and the bounce (>3%) / complaint (≥1) breach
thresholds match the phase 0 breaker.

## Exit test — not yet run

The roadmap's exit test is "with seeded test rows the scoreboard shows correct
numbers and excludes `is_test` from live metrics". It needs a real Postgres; this
workspace has neither Postgres nor the Supabase CLI, so the SQL is **compiled by
nothing and executed by nothing** yet. It will be exercised on the deployed
database after this migration is applied.

## What is not built

- No trend over time (no snapshots table); the board is a live read.
- No per-service profit split yet — that needs `service_catalog` joins and is
  part of the later sales work.
- No charts beyond the funnel rows; the roadmap explicitly defers "fancy charts".
