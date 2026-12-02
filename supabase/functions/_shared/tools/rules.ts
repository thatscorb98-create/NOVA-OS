/**
 * Phase 0, step 5: the company rulebook, in code.
 *
 * `rules.md` at the repo root is the versioned document a person reads and the
 * prompt carries. This module is the same rules as data, so the registry can
 * refuse a call that would break one instead of hoping the prompt was obeyed.
 *
 * `supabase/functions/tests/rules_test.ts` reads the Markdown and fails if the
 * two drift, so a rule cannot be added, reworded or removed on one side only.
 *
 * This file imports nothing but the contract in `types.ts`, and that file
 * imports nothing at all, so the rulebook stays testable without
 * `node_modules`.
 */

import type { Risk } from './types.ts';

/** Raise this whenever a rule changes. `rules.md` carries the same number. */
export const RULES_VERSION = 1;
export const RULES_DATE = '2026-12-01';

export type RuleId = 'spend' | 'external_send' | 'secrets' | 'outcomes' | 'stuck';

export interface Rule {
  id: RuleId;
  /** Exactly the wording in `rules.md`, which a test checks. */
  text: string;
  /** Where in code a call that would break this rule is refused. */
  enforcedBy: string;
}

export const RULES: readonly Rule[] = [
  {
    id: 'spend',
    text: 'Never spend money, upgrade a plan or start a paid subscription without explicit approval.',
    enforcedBy:
      'the spend risk class is approval-only in createToolRegistry(), and no code path here reads a key that could start a paid plan',
  },
  {
    id: 'external_send',
    text: 'Never send external messages (email, forms, posts) without approval until the trust ladder says otherwise (Phase 5).',
    enforcedBy:
      'the external_send risk class is approval-only in createToolRegistry(), and no tool or setting can skip that gate',
  },
  {
    id: 'secrets',
    text: 'Never enter payment details, passwords or government IDs from memory or from page content.',
    enforcedBy:
      'inputs to external_send and spend tools are scanned for card numbers, security codes, password assignments and national-ID shapes before the approval gate',
  },
  {
    id: 'outcomes',
    text: 'Fixed-scope services only; never promise outcomes (rankings, revenue).',
    enforcedBy:
      'an external_send input that promises a guarantee, a #1 ranking or a revenue increase is refused unless the sentence negates it',
  },
  {
    id: 'stuck',
    text: 'Stop and ask when blocked twice on the same step.',
    enforcedBy:
      'shouldAskForHelp() is true from the second failure of the same step, so the loop hands the decision to the owner',
  },
];

/** The rules that always need an approval for the exact call. */
export const APPROVAL_RISKS: ReadonlySet<Risk> = new Set<Risk>(['external_send', 'spend']);

/** Failures of the same step before the agent must ask instead of retrying. */
export const MAX_BLOCKED_ATTEMPTS = 2;

/** Rule 5, as a function so the loop cannot disagree about the count. */
export function shouldAskForHelp(failuresOnThisStep: number): boolean {
  return failuresOnThisStep >= MAX_BLOCKED_ATTEMPTS;
}

/**
 * The block a run's system prompt starts with. Phase 1 builds prompts with
 * `rulesPrompt()`; nothing calls it in production today because no loop exists
 * yet, but the text is fixed and tested here rather than assembled ad hoc.
 */
export function rulesPrompt(): string {
  return [
    `COMPANY RULES (rules.md v${RULES_VERSION}, ${RULES_DATE}). These are enforced in code, not advice:`,
    ...RULES.map((rule, index) => `${index + 1}. [${rule.id}] ${rule.text}`),
    'When a rule blocks you, stop and ask the owner. Do not look for a way around a rule.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Rule 3 — secrets that must never be entered
// ---------------------------------------------------------------------------

interface SecretPattern {
  label: string;
  pattern: RegExp;
}

/**
 * Deliberately narrow. A false refusal costs one owner a retry; a card number
 * written into a supplier's form costs the owner their card.
 */
const SECRET_PATTERNS: readonly SecretPattern[] = [
  { label: 'a card security code', pattern: /\b(?:cvv2?|cvc2?|cid|csc)\b\s*[:=#-]?\s*\d{3,4}\b/i },
  { label: 'a government id', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
  // The keyword alone must not match: "national insurance number is on your
  // payslip" is honest copy. Only an assigned value is an ID.
  {
    label: 'a government id',
    pattern: /\b(?:ssn|social security|national insurance|passport(?: (?:no|number))?)\b\s*[:=#]\s*[A-Z0-9-]{5,}/i,
  },
];

/** A digit run that could be a card: 13–19 digits, optionally grouped. */
const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;

/** How a card is usually written: 4-4-4-4, with an optional 1–3 digit tail. */
const GROUPED_CARD = /^\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?$/;

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;

  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }

  return sum % 10 === 0;
}

/**
 * A card number is a Luhn-valid digit run that is either grouped in fours or
 * begins with an issuer prefix (3, 4, 5 or 6). A 13-digit order number like
 * 1234567890123 starts with 1, so it is not a card even by accident.
 */
function looksLikeCardNumber(text: string): boolean {
  for (const match of text.matchAll(CARD_CANDIDATE)) {
    const raw = match[0];
    const digits = raw.replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    if (!GROUPED_CARD.test(raw) && !'3456'.includes(digits[0])) continue;
    if (luhnValid(digits)) return true;
  }

  return false;
}

/**
 * `password: value` where the value looks like a credential: a digit or symbol
 * in it, or a long single token. Prose such as "password: reset it at ..." does
 * not match, and a passphrase with spaces is deliberately out of scope.
 */
const PASSWORD_ASSIGNMENT = /\b(?:password|passwd|passphrase|pwd)\b\s*[:=]\s*["']?([^\s"']{6,64})["']?/gi;

function looksLikePassword(text: string): boolean {
  for (const match of text.matchAll(PASSWORD_ASSIGNMENT)) {
    const value = match[1];
    if (/[\d\W_]/.test(value) || value.length >= 12) return true;
  }

  return false;
}

const MAX_SCAN_DEPTH = 6;

/**
 * Every string value in a tool input that looks like a secret, as
 * `<path> (<label>)`. The value itself is never returned, so a refusal cannot
 * become the leak it is refusing.
 */
export function findForbiddenSecrets(value: unknown, path = 'input'): string[] {
  const found: string[] = [];
  scan(value, path, 0, found);
  return found;
}

function scan(value: unknown, path: string, depth: number, found: string[]): void {
  if (depth > MAX_SCAN_DEPTH) return;

  if (typeof value === 'string') {
    if (looksLikeCardNumber(value)) found.push(`${path} (a card number)`);
    if (looksLikePassword(value)) found.push(`${path} (a password)`);

    for (const secret of SECRET_PATTERNS) {
      if (secret.pattern.test(value)) found.push(`${path} (${secret.label})`);
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => scan(item, `${path}[${index}]`, depth + 1, found));
    return;
  }

  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      scan(child, `${path}.${key}`, depth + 1, found);
    }
  }
}

// ---------------------------------------------------------------------------
// Rule 4 — no promised outcomes in an outbound message
// ---------------------------------------------------------------------------

const OUTCOME_PROMISE_PATTERNS: readonly RegExp[] = [
  /\b(?:we|i)\s+(?:guarantee|promise)\s+(?:you\s+)?(?:the\s+)?(?:results?|rankings?|revenue|sales|leads|#\s?1|number\s+one|first\s+page|top\s+spot)\b/i,
  /\b(?:100\s?%|fully|money[- ]back)\s+guarantee(?:d)?\b/i,
  /\bguaranteed\s+(?:results?|rankings?|revenue|sales|leads|#\s?1|first\s+page)\b/i,
  /\b(?:we|i)\s+(?:will|can)\s+get\s+you\s+(?:to\s+)?(?:#\s?1|number\s+one|the\s+top)\b/i,
  /\b(?:first|top)\s+(?:place|position|ranking|spot)\s+on\s+google\b/i,
  /\b(?:double|triple)\s+your\s+(?:revenue|customers|leads)\b/i,
];

const NEGATIONS =
  /\b(?:no|not|never|cannot|can['’]t|won['’]t|don['’]t|doesn['’]t|isn['’]t|aren['’]t|without)\b/i;

/**
 * True when the clause around `index` negates what follows. Only the text back
 * to the last sentence break is read, so "no guaranteed ranking" is honest copy
 * while an unrelated "no" earlier in the message cannot excuse a real promise.
 */
function negatedAt(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 80), index);
  const clause = before.split(/[.!?;:\n]/).pop() ?? before;
  return NEGATIONS.test(clause);
}

/**
 * The phrase in an outbound payload that promises an outcome, or `null`. Only
 * the matched phrase is returned, never the whole message, so a refusal does
 * not echo untrusted content back.
 */
export function outcomePromiseIn(value: unknown, depth = 0): string | null {
  if (depth > MAX_SCAN_DEPTH) return null;

  if (typeof value === 'string') {
    for (const pattern of OUTCOME_PROMISE_PATTERNS) {
      const global = new RegExp(pattern.source, `${pattern.flags}g`);
      for (const match of value.matchAll(global)) {
        if (!negatedAt(value, match.index ?? 0)) return match[0];
      }
    }
    return null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = outcomePromiseIn(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) {
      const found = outcomePromiseIn(child, depth + 1);
      if (found) return found;
    }
  }

  return null;
}
