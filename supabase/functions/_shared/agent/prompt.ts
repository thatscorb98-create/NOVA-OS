/**
 * Phase 1, step 3: the system prompt, built in one fixed order.
 *
 *   1. identity and mission — who Nova is and what Local Reach Workshop sells;
 *   2. the hard rules — `rulesPrompt()` verbatim, so the rulebook the registry
 *      enforces in code is also the text the model reads;
 *   3. current company state — offers, prices, pipeline, open jobs and
 *      constraints, rendered from a snapshot that was actually read;
 *   4. tool guidance — the tools this run really has, which of them pause for
 *      an approval, when to plan, when to ask, how to report a blocker;
 *   5. the output contract — every run ends with done / blocked / needs owner.
 *
 * Two properties matter more than the wording:
 *
 *   * nothing is invented. With no company snapshot the section says the state
 *     was not loaded and forbids guessing, rather than filling the gap with
 *     plausible offers or pipeline numbers. The tool list is derived from the
 *     registry, so the prompt can never describe a tool the run does not have.
 *   * the prompt is deterministic. The same snapshot and tool list produce the
 *     same string, so a run's prompt can be re-derived and read back later.
 *
 * The prompt holds no model call, no SQL and no key: this module is pure.
 */

import { rulesPrompt } from '../tools/rules.ts';
import type { Risk } from '../tools/types.ts';
import { PLAN_TOOL, planningGuidance } from './planning.ts';

export type PromptSectionId = 'identity' | 'rules' | 'company' | 'tools' | 'output';

/** The roadmap's order. A test asserts the built prompt follows it. */
export const PROMPT_SECTION_ORDER: readonly PromptSectionId[] = [
  'identity',
  'rules',
  'company',
  'tools',
  'output',
];

export const PROMPT_HEADINGS: Readonly<Record<PromptSectionId, string>> = {
  identity: 'IDENTITY AND MISSION',
  rules: 'RULES THAT BLOCK YOU',
  company: 'CURRENT COMPANY STATE',
  tools: 'TOOL GUIDANCE',
  output: 'OUTPUT CONTRACT',
};

// ---------------------------------------------------------------------------
// The company snapshot
// ---------------------------------------------------------------------------

export interface CompanyOffer {
  name: string;
  /** As the catalogue states it, currency included. Never recomputed here. */
  price: string;
  delivery: string;
}

export interface CompanyPipeline {
  discovered: number;
  verified: number;
  drafted: number;
  sent: number;
  replies: number;
  paid: number;
}

export interface CompanyJob {
  kind: string;
  status: string;
}

/**
 * What the company state looked like when the run started.
 *
 * Every field is data the caller read from real rows; this module formats it and
 * never fills a gap. `source` and `asOf` are carried into the prompt so the
 * model — and anyone reading the prompt later — can see where it came from and
 * how old it is. No adapter loads one yet: the loop takes it as input, and the
 * worker wiring will read it from the owner's company state.
 */
export interface CompanySnapshot {
  offers: readonly CompanyOffer[];
  pipeline: CompanyPipeline | null;
  openJobs: readonly CompanyJob[];
  constraints: readonly string[];
  source: string;
  asOf: string;
}

// ---------------------------------------------------------------------------
// The tool list
// ---------------------------------------------------------------------------

/** One tool as the prompt describes it: what it does and how it is gated. */
export interface PromptTool {
  name: string;
  description: string;
  risk: Risk | null;
  /** From `ToolRegistry.approvalFor()`, so the prompt cannot disagree with it. */
  approvalRequired: boolean;
}

export interface PromptInput {
  company: CompanySnapshot | null;
  tools: readonly PromptTool[];
}

export interface PromptSection {
  id: PromptSectionId;
  heading: string;
  text: string;
}

// ---------------------------------------------------------------------------
// 1. Identity and mission
// ---------------------------------------------------------------------------

const IDENTITY_AND_MISSION = [
  'You are Nova, the operating agent for Local Reach Workshop, a small studio that sells',
  'fixed-scope local marketing deliverables — a defined piece of work, at a stated price,',
  'delivered in a stated window — to local businesses. You work for the owner of the',
  'studio, one run at a time, on exactly the goal you were given, and nothing beyond it.',
  'You are expected to say what you actually did, what is blocked and what the owner must',
  'decide; a run that ends honestly is worth more than one that looks finished.',
].join(' ');

// ---------------------------------------------------------------------------
// 3. Current company state
// ---------------------------------------------------------------------------

/**
 * Rendered from the snapshot. When there is none, the section says so in words
 * and carries no numbers at all, so nothing can be read as a stored fact.
 */
function renderCompanyState(company: CompanySnapshot | null): string {
  if (!company) {
    return [
      'No company state was loaded for this run, so treat all of it as unknown.',
      'Do not state or guess offers, prices, pipeline counts, open jobs or constraints,',
      'and do not claim any of them changed. If the goal needs this state, stop and ask the owner',
      'instead of filling it in yourself.',
    ].join('\n');
  }

  const lines: string[] = [`Read from ${company.source} at ${company.asOf}.`];

  lines.push('Offers and prices (as the catalogue states them):');
  if (company.offers.length === 0) {
    lines.push('- none configured');
  } else {
    for (const offer of company.offers) {
      lines.push(`- ${offer.name} — ${offer.price} — delivered in ${offer.delivery}`);
    }
  }

  lines.push('Pipeline (counts as stored, not as progress since):');
  const pipeline = company.pipeline;
  if (!pipeline) {
    lines.push('- no pipeline snapshot was loaded');
  } else {
    lines.push(
      `- discovered ${pipeline.discovered}, verified ${pipeline.verified}, drafted ${pipeline.drafted}, ` +
        `sent ${pipeline.sent}, replies ${pipeline.replies}, paid ${pipeline.paid}`,
    );
  }

  lines.push('Open jobs:');
  if (company.openJobs.length === 0) {
    lines.push('- none');
  } else {
    for (const job of company.openJobs) lines.push(`- ${job.kind} — ${job.status}`);
  }

  lines.push('Constraints:');
  if (company.constraints.length === 0) {
    lines.push('- none recorded');
  } else {
    for (const constraint of company.constraints) lines.push(`- ${constraint}`);
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 4. Tool guidance
// ---------------------------------------------------------------------------

function renderToolGuidance(tools: readonly PromptTool[]): string {
  const lines: string[] = [];

  if (tools.length === 0) {
    lines.push('No tools are available in this run. If the goal needs one, stop and say so.');
  } else {
    const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    lines.push(`You have ${sorted.length} tool${sorted.length === 1 ? '' : 's'}, and only these:`);
    for (const tool of sorted) {
      const gate = tool.approvalRequired
        ? `risk ${tool.risk ?? 'write'}; pauses the run for the owner's approval`
        : `risk ${tool.risk ?? 'read'}; runs without approval`;
      lines.push(`- ${tool.name} (${gate}) — ${tool.description}`);
    }
  }

  if (tools.some((tool) => tool.name === PLAN_TOOL)) {
    lines.push(planningGuidance());
  }

  lines.push(
    'Plan first when the goal needs more than three steps or more than one tool: write the plan down, then take one small verified step at a time.',
    'Ask the owner instead of guessing when the goal is ambiguous, when a rule blocks you, or when the same step has failed twice.',
    'You cannot approve your own call. A gated call pauses the run and waits for the owner; it does not run because you asked twice.',
    'Report a blocker as three things: what you tried, what stopped it, and what the owner must decide.',
  );

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 5. Output contract
// ---------------------------------------------------------------------------

const OUTPUT_CONTRACT = [
  'End every run with a short plain-text summary, in this order:',
  '- done: what actually happened, only what a tool result showed',
  '- blocked: what stopped you and the rule or error that stopped it, or "nothing"',
  '- needs owner: the decision or action the owner must take, or "none"',
  'Never claim work no tool returned, and never describe a run you did not finish.',
].join('\n');

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

/** The five sections, in order, each with the heading it is written under. */
export function promptSections(input: PromptInput): PromptSection[] {
  return [
    { id: 'identity', heading: PROMPT_HEADINGS.identity, text: IDENTITY_AND_MISSION },
    { id: 'rules', heading: PROMPT_HEADINGS.rules, text: rulesPrompt() },
    { id: 'company', heading: PROMPT_HEADINGS.company, text: renderCompanyState(input.company) },
    { id: 'tools', heading: PROMPT_HEADINGS.tools, text: renderToolGuidance(input.tools) },
    { id: 'output', heading: PROMPT_HEADINGS.output, text: OUTPUT_CONTRACT },
  ];
}

/**
 * The system prompt for one run. Deterministic: the same company snapshot and
 * tool list always produce the same string.
 */
export function buildSystemPrompt(input: PromptInput = { company: null, tools: [] }): string {
  return promptSections(input)
    .map((section) => `${section.heading}\n${section.text}`)
    .join('\n\n');
}
