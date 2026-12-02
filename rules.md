# Company rules

**Version: 1 — 2026-12-01.**

This is the company constitution. Every run loads it, and the places where the
agent could break a rule are gated in code rather than trusted to the prompt.
The wording here and the `text` of each rule in
`supabase/functions/_shared/tools/rules.ts` must stay identical: a unit test
reads this file and fails on any drift, and the same test fails if a rule is
added to one side only.

The machine-readable side is `RULES` in `_shared/tools/rules.ts`;
`rulesPrompt()` renders this list for the model, and `createToolRegistry()`
refuses a call that would break a rule.

## The five rules

1. Never spend money, upgrade a plan or start a paid subscription without explicit approval.
   - Enforced by: the `spend` risk class can never run without an approval for
     that exact tool, and no code path here reads a provider key that could
     start a paid plan.
   - `payments_live` and `stripe_live_mode` stay false, and the agent never
     flips them.

2. Never send external messages (email, forms, posts) without approval until the trust ladder says otherwise (Phase 5).
   - Enforced by: the `external_send` risk class is approval-only in
     `createToolRegistry()`; no tool or setting can skip that gate. The trust
     ladder is Phase 5 and does not exist yet.

3. Never enter payment details, passwords or government IDs from memory or from page content.
   - Enforced by: every input to an `external_send` or `spend` tool is scanned
     for card numbers, security codes, password assignments and national-ID
     shapes before the approval gate. A card number has to be written in
     4-digit groups, or start with an issuer prefix, and pass the Luhn checksum,
     so a long order number is not refused. A match is refused and the value is
     not echoed back in the refusal.

4. Fixed-scope services only; never promise outcomes (rankings, revenue).
   - Enforced by: an `external_send` input that promises a guarantee, a #1
     ranking or a revenue increase is refused; a sentence that negates the
     promise ("we cannot guarantee a ranking") is not refused. The offer stays a
     fixed scope of work.

5. Stop and ask when blocked twice on the same step.
   - Enforced by: `shouldAskForHelp()` returns true from the second failure of
     the same step, so the loop hands the decision to the owner instead of
     retrying a third time.

## What is deliberately not here

- No rule tells the agent to keep working through a blocker: rule 5 is the
  opposite, and it wins.
- No rule is "best effort". Each one has a refusal path in code, named in its
  `enforcedBy`.
- Changing a rule means editing this file and `rules.ts` together and raising
  `RULES_VERSION`. The test that keeps them in step is the guard against a
  quiet amendment.
