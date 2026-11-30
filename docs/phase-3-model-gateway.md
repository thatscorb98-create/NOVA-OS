# Phase 3 — server-side model gateway with budget enforcement

Status: **built and deployed 2026-11-30, with the app panel in 0.15.0 (27).** The wire client, the ledger functions
and the `ai.probe` job exist and are covered by 19 unit tests. The migration is
applied to the deployed database and was verified over psql (run `46357536147`:
four autonomy migrations, `ai_reserve`/`ai_settle`/`ai_fail`/`ai_gateway_state`,
the seven new `ai_ledger` columns, `ai_enabled` defaulting to false, no owner
switched on). No call has reached NVIDIA, because the server-side key is the
owner's to add.

## What this phase is for

Until now the only model access was the key typed into the phone, which is fine
for the owner's own drafting and useless for a loop that runs while the phone is
closed. Phase 3 gives the worker its own access, with the two things a
server-side model needs before it can be trusted with money:

- a **hard cap** that refuses the call before the provider is contacted, and
- a **schema** the answer must satisfy before any code reads it.

## Enforced rules

| Rule | Where it lives | What happens when it is broken |
| --- | --- | --- |
| Owner kill switch | `business_settings.ai_enabled` (default `false`) | `ai_reserve` writes a `refused` ledger row and returns `kill_switch`; no provider request is made |
| Budget | `ai_budget_cents` vs `ai_spend_cents`, checked under a row lock | `ai_reserve` writes a `refused` row and returns `budget_exhausted` |
| One call per job | unique index on `(owner_id, idempotency_key)` | a repeat reservation returns `duplicate` with the first ledger id instead of spending again |
| Cost before the fact | `ai_reserve` charges the estimate immediately | two concurrent callers cannot both pass on the same remaining budget |
| Cost after the fact | `ai_settle` reconciles to the provider's real token counts | a validator failure is still charged, because the provider produced tokens |
| Unknown outcome | `ai_fail` keeps the reservation charged and records the error | a timeout or reset cannot be silently refunded and spent twice |
| JSON only | `parseJsonObject` | an array, prose around the object, two objects or an empty answer is a failure |
| Schema only | `validateSchema` with `additionalProperties: false` | an extra field — the injection route for a new claim — is a violation |
| No tools | request body | `tools` and `tool_choice` are never sent; the model cannot act |
| Untrusted data apart | `buildPrompt` | website and email text travels only inside `{"data": …}` in the user message, never in the instruction |

Cost is recorded in whole cents and a call is never free: the estimate rounds up
to at least one cent. A cheap call is therefore charged slightly more than it
costs, never less. That is the safe direction for a number the Scoreboard
subtracts from revenue.

## Schema

`ai_ledger` (extended, additive):

| Column | Meaning |
| --- | --- |
| `idempotency_key` | one call per owner and key; unique where not null |
| `input_fact_ids text[]` | the fact ids the prompt was allowed to carry |
| `output jsonb` | the validated object, or a truncation marker above 8,000 characters |
| `validator`, `validator_reason` | `pass`, `fail` or `skipped`, with the first violations |
| `latency_ms`, `attempts` | how long the slowest attempt took, and how many were made |

`business_settings.ai_enabled boolean not null default false` is the switch.
`payments_live`, `stripe_live_mode` and `auto_send_outreach` are untouched and
stay false; AI spending is a separate, smaller permission.

## Functions

| Function | Caller | Purpose |
| --- | --- | --- |
| `ai_reserve(owner, job, purpose, model, key, prompt_hash, estimate, fact_ids)` | service role only | the only way to spend; returns `ok`, `kill_switch`, `budget_exhausted` or `duplicate` |
| `ai_settle(ledger_id, tokens_in, tokens_out, cents, output, validator, reason, latency, attempts)` | service role only | reconcile a reservation with what happened |
| `ai_fail(ledger_id, error)` | service role only | mark a call that produced no usable response; the reservation stays charged |
| `ai_gateway_state(owner?)` | owner session or service role | `aiEnabled`, budget, spend, remaining, last ten calls |

`ai_gateway_state` is owner-scoped: an app session is refused another owner's
company, the same rule `nova_loop_snapshot` uses.

## Code

- `supabase/functions/_shared/llm.ts` — config from env, cost estimate, prompt
  construction, JSON parsing, schema validation, the ledger port, the NIM
  transport, and `structuredCall`, which is the single entry point every later
  phase uses.
- `supabase/functions/_shared/handlers/gateway.ts` — `ai.probe`, the smallest
  honest call: one instruction, one strict two-field schema, an owner-supplied
  sample. It reports whether the model's own word count matched the real one
  rather than hiding the mismatch, because a model number is never a fact.
- `supabase/functions/tests/llm_gateway_test.ts` — 19 tests.

## Secrets (owner's, not the agent's)

Set these in Supabase edge function secrets. The gateway refuses with `no_key`
and contacts nobody until `NIM_API_KEY` exists.

| Secret | Required | Default |
| --- | --- | --- |
| `NIM_API_KEY` | yes | — |
| `NIM_BASE_URL` | no | `https://integrate.api.nvidia.com/v1` |
| `NIM_MODEL` | no | `meta/llama-3.1-8b-instruct` |
| `NIM_CENTS_PER_1K_INPUT` | no | `0.02` |
| `NIM_CENTS_PER_1K_OUTPUT` | no | `0.04` |
| `NIM_TIMEOUT_MS` | no | `30000` (clamped 1s–60s) |
| `NIM_MAX_ATTEMPTS` | no | `2` (clamped 1–3) |
| `NIM_MAX_OUTPUT_TOKENS` | no | `800` (clamped 64–2000) |

## Turning it on

1. Set `NIM_API_KEY` in edge secrets.
2. `update business_settings set ai_enabled = true, ai_budget_cents = 50 where owner_id = '<owner>';`
   — a budget of `0` refuses every call even with the switch on.
3. Queue a probe: `select enqueue_agent_job('ai.probe', '{}'::jsonb, 'probe:1', 100, null, '<owner>');`
4. Read `select ai_gateway_state('<owner>');` for the ledger row and the
   remaining budget, or the row that says `refused` with its reason.

To stop spending immediately: set `ai_enabled = false`. In-flight calls still
settle; nothing new is reserved.

## Tests

`deno test --allow-env supabase/functions/tests/llm_gateway_test.ts` → 19 passed.

The tests that answer the roadmap's exit test:

- **budget**: `an exhausted budget refuses the call` — refusal, zero transport
  calls, nothing settled;
- **kill switch**: `the kill switch refuses before any provider is contacted` —
  same three assertions;
- **injection**: `an injected claim inside the data is rejected by the schema` —
  a page that asks for `price_cents` and `guarantee` fields gets a schema
  failure, the violations name both fields, no value is returned, and the call
  is still charged because tokens were spent.

Also covered: duplicate idempotency keys, a missing key, retryable 5xx versus a
non-retried 401, bounded attempts on timeout, prompt hashing, and that the
request body carries no tools and no untrusted text in the system message.

## The panel (0.15.0)

**System → AI gateway** reads `ai_gateway_state()` and writes through
`set_ai_gateway(p_enabled, p_budget_cents)`. The function repeats the gateway's
own guards — a zero budget cannot be switched on, the budget cannot be cut below
money already spent, the ceiling is 100000 cents — so the panel cannot put the
owner in a state the worker would refuse. The screen shows spend against budget,
the remaining allowance, the last ten calls (purpose, status, validator, tokens,
cost) and a **probe** button that queues `ai.probe`, optionally draining the
worker so the result appears immediately. The System tab carries a summary of
the same state. Switching off takes effect on the next call: `ai_reserve` checks
the switch under a row lock before anything is sent.

## What is not proven

- **No call has been made.** Without `NIM_API_KEY` the gateway stops at
  `no_key`; `structuredCall` has only ever run against a fake transport.
- **The gateway has only ever run against a fake transport.** The objects exist on
  the deployed database, but no request has been sent to NVIDIA and no
  `ai_ledger` row beyond a refusal has been written.
- **`response_format: json_object` is untested against this deployment.** Some
  NIM models accept it and some ignore it. The schema validator, not that field,
  is what decides, so an ignored field costs an extra rejected answer rather
  than a bad one.
- **Rate limits are unmeasured.** A 429 is retried once and then failed; the
  free tier's per-minute ceiling has not been exercised.
- **Cost is modelled, not observed.** `NIM_CENTS_PER_1K_*` is a configured list
  price, not an invoice figure; the Scoreboard's cost line inherits that
  approximation.
