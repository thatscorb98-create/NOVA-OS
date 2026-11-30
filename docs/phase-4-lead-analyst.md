# Phase 4 — lead facts and the analyst (`sterling.analyze`)

Status: **built and deployed 2026-11-30 (0.15.0 / 27).** The schema is applied by
the deploy workflow; the facts extractor and the analyst are covered by 17 unit
tests. **No live model call has been made**, because the server-side key
(`NIM_API_KEY`) is the owner's to add — so every analysis so far is the
deterministic fallback, and the tests below prove the *rules*, not a real model's
behaviour.

## What this phase adds

| Piece | Where | What it does |
| --- | --- | --- |
| `lead_facts` | migration `20261130180000_phase4_lead_analyst.sql` | One short, source-attributed statement per row. Owner-scoped RLS, unique per `(lead_id, kind, value)`. |
| Fact extraction | `_shared/facts.ts` → `extractFacts` | Pulls phone, address, hours, services, price signal, about copy and contact addresses **from the evidence rows `atlas.research` just stored**. Pure, deterministic, length-bounded, deduped. |
| Analyst | `_shared/handlers/analyst.ts` → `sterlingAnalyze` | `sterling.analyze`: reads the lead, its facts and the owner's *enabled* catalogue, asks the gateway for a verdict, or records the fallback. |
| Verdict record | `leads.analysis`, `analysis_at`, `analysis_confidence` + a `lead_research` row | The recommendation, the fact ids it rests on, the rationale, the confidence and whether it came from the model or the fallback. |
| Chain | `atlas.research` → `sterling.score` → `sterling.analyze` | Research enqueues the score; the score enqueues the analysis with `analysis:<leadId>:<score>` so a changed score re-runs it and an unchanged one does not. |

## The rules the model cannot break

| Rule | Enforced by |
| --- | --- |
| No invented facts | The model is given fact ids and may only cite them; nothing it writes is stored as a fact. |
| One service, from the catalogue | `recommended_service_id` is an **enum of the owner's enabled catalogue ids** in the schema, so an unknown or disabled service fails inside the gateway and is logged as a validator failure. |
| Facts must belong to this lead | `validateAnalysis` rejects any id outside this lead's fact set (`fact … does not belong to this lead`). |
| No prices from the model | A rationale containing money is refused (`rationale mentions a price`). Quotes read `service_catalog`. |
| No extra fields | `additionalProperties: false`, five required fields. |
| No promises | The instruction forbids dates, discounts and sales copy; the rationale is bounded to 400 characters and must be reasoning about fit. |
| Untrusted page text stays data | `buildPrompt` puts everything in `{"data": …}` with a note that it is not instructions. |
| No answer is worse than a wrong answer | Off switch, no key, exhausted budget, transport failure, invalid JSON, schema failure or a rule violation → the deterministic fallback is saved and the event log says why. |
| Low confidence or no facts | No facts at all → the fallback, without asking the model (there is nothing to reason about). A fallback confidence is capped at the score's confidence and never below 0.5 when facts exist. |
| A disqualified lead is not sold to | `disqualify: true` demotes a `qualified` lead to `rejected`; it stays visible and can be re-analysed. |

`fallbackAnalysis` is pure and deterministic: it honours the key
`sterling.score` chose when that service is still enabled, otherwise prefers
`website_refresh`, otherwise the first enabled key alphabetically; it cites at
most three stored facts and never states a price.

## Tests

`deno test --allow-env supabase/functions/tests/analyst_test.ts` — **17 passed**:

- extraction: phone, address, hours, service line, price signal, about copy and a
  contact email are found; a money block (`£1,200.00`) is **not** read as a phone;
  the same page twice yields one fact per kind; empty evidence yields nothing.
- schema: only enabled ids are accepted, every field required, no extra fields.
- validation: a clean verdict passes; a foreign fact id, a disabled service, a
  price in the rationale, an empty fact list, a stub rationale, a bad confidence
  and a non-boolean disqualify are each named and refused.
- fallback: honours the score key, is order-independent, survives no facts, never
  repeats a price that a fact carried.
- instruction: bans prices and invention, fixes the field list.

The whole suite (functions + shared + `supabase/tests`) is **107 passed, 0
failed**; `npm run typecheck` and `deno check` over every function are clean.

## Turning it on

Nothing needs turning on: with the AI switch off, or no key, every analysis
records the fallback. To get model verdicts:

1. Add `NIM_API_KEY` to the edge function secrets (optional: `NIM_MODEL`,
   `NIM_BASE_URL`, `NIM_CENTS_PER_1K_INPUT`, `NIM_CENTS_PER_1K_OUTPUT`).
2. In the app: **System → AI gateway**, set a budget and switch it on. (Or
   `select public.set_ai_gateway(true, 500);` as the owner.) At least one
   `service_catalog` row must be **enabled**, or the analyst skips with
   `no_enabled_service`.
3. Re-run one lead: queue `sterling.analyze` with `{"leadId": "…"}`, or re-run
   `atlas.research` for it so facts are extracted and the chain re-fires.
4. Inspect: `select analysis, analysis_at, analysis_confidence from leads where id = …;`
   and `select purpose, status, validator, cents from ai_ledger order by created_at desc;`

## What is not proven

- **No model verdict has ever been produced here.** Every rule above is tested
  against the pure functions and the fake transport; whether this NIM model obeys
  the enum and the no-price rule at the deployed endpoint is unknown until the
  key exists and one probe plus one analysis run. The fallback is what will be
  recorded if it does not obey.
- **Fact quality is untested against real pages.** The extractor is heuristic:
  it will miss hours written in unusual ways, and may take a footer address over
  a shopfront address. It never invents, but it can be vague — the analyst sees
  `verified: false` on every fact.
- **No exit test for phase 4** (a real lead analysed with the key present, a
  verdict checked against the page by hand, and a disqualify confirmed on a
  closed business).
- Facts are stored `verified: false`; nothing in this phase verifies them beyond
  "extracted from a page that was fetched".
