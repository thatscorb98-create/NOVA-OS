import {
  buildSystemPrompt,
  promptSections,
  PROMPT_HEADINGS,
  PROMPT_SECTION_ORDER,
  type CompanySnapshot,
  type PromptTool,
} from '../_shared/agent/prompt.ts';
import {
  runAgentLoop,
  type AgentDeps,
  type AgentModelOutcome,
  type AgentModelRequest,
  type AgentRun,
} from '../_shared/agent/loop.ts';
import { createToolRegistry } from '../_shared/tools/registry.ts';
import { rulesPrompt } from '../_shared/tools/rules.ts';
import type { CostStore } from '../_shared/tools/cost_guard.ts';
import type { Tool } from '../_shared/tools/types.ts';

/**
 * Phase 1, step 3 tests — the system prompt structure.
 *
 *   deno test --allow-env supabase/functions/tests/system_prompt_test.ts
 *
 * Offline and pure: the prompt is a function of a company snapshot and a tool
 * list, and the one integration test drives the loop against fakes. No
 * database, no provider, no model call, no money.
 *
 * What these tests prove: the five sections appear in the roadmap's order;
 * each one says what it is for; the rules are `rulesPrompt()` verbatim; a
 * company snapshot is rendered from its own values and a missing one is stated
 * as missing with no numbers invented; the tool guidance describes exactly the
 * tools the run has, with the registry's own approval decision; the output
 * contract asks for done, blocked and needs owner; the prompt is deterministic;
 * and the loop actually sends this prompt.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function snapshot(overrides: Partial<CompanySnapshot> = {}): CompanySnapshot {
  return {
    offers: [
      { name: 'Google Business Profile cleanup', price: 'GBP 120 one-off', delivery: '2 working days' },
      { name: 'Local landing page', price: 'GBP 450 one-off', delivery: '5 working days' },
    ],
    pipeline: { discovered: 12, verified: 5, drafted: 3, sent: 2, replies: 1, paid: 1 },
    openJobs: [{ kind: 'atlas.research', status: 'running' }],
    constraints: ['Live sending stays off until the owner flips auto_send_outreach.'],
    source: 'the owner row read by company_state()',
    asOf: '2026-12-02T09:00:00Z',
    ...overrides,
  };
}

function guidance(): PromptTool[] {
  return [
    { name: 'fetch_page', description: 'Read one public page.', risk: 'read', approvalRequired: false },
    { name: 'send_email', description: 'Send one email to one contact.', risk: 'external_send', approvalRequired: true },
  ];
}

function sectionText(id: (typeof PROMPT_SECTION_ORDER)[number]): string {
  const section = promptSections({ company: snapshot(), tools: guidance() }).find((s) => s.id === id);
  if (!section) throw new Error(`the prompt has no ${id} section`);
  return section.text;
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// ---------------------------------------------------------------------------
// The structure
// ---------------------------------------------------------------------------

Deno.test('the prompt has the five sections, in the roadmap order, once each', () => {
  const prompt = buildSystemPrompt({ company: snapshot(), tools: guidance() });
  const sections = promptSections({ company: snapshot(), tools: guidance() });

  assert(
    sections.map((section) => section.id).join(',') === PROMPT_SECTION_ORDER.join(','),
    'the sections are exactly the five, in order',
  );

  let last = -1;
  for (const id of PROMPT_SECTION_ORDER) {
    const heading = PROMPT_HEADINGS[id];
    const at = prompt.indexOf(heading);
    assert(at > last, `${id} comes after the section before it`);
    assert(occurrences(prompt, heading) === 1, `${id} has one heading`);
    last = at;
  }

  assert(
    prompt.startsWith(PROMPT_HEADINGS.identity),
    'the prompt opens with identity and mission',
  );
  assert(
    prompt.trimEnd().endsWith(sectionText('output')),
    'the prompt ends with the output contract',
  );
});

Deno.test('identity and mission is one paragraph about the studio and the agent', () => {
  const identity = sectionText('identity');

  assert(identity.includes('Local Reach Workshop'), 'the studio is named');
  assert(identity.includes('fixed-scope'), 'the kind of work is stated');
  assert(identity.includes('one run at a time'), 'the run boundary is stated');
  assert(identity.includes('owner'), 'who the agent works for is stated');
  assert(!identity.includes('\n'), 'it is one paragraph');
});

Deno.test('the hard rules are rulesPrompt() verbatim, every rule included', () => {
  const rules = sectionText('rules');

  assert(rules === rulesPrompt(), 'the rules section is the rulebook itself, not a paraphrase');
  for (const id of ['spend', 'external_send', 'secrets', 'outcomes', 'stuck']) {
    assert(rules.includes(`[${id}]`), `rule ${id} is present`);
  }
});

// ---------------------------------------------------------------------------
// Company state
// ---------------------------------------------------------------------------

Deno.test('a company snapshot is rendered from its own values and source', () => {
  const company = sectionText('company');

  for (const offer of snapshot().offers) {
    assert(company.includes(offer.name), `the offer ${offer.name} is listed`);
    assert(company.includes(offer.price), 'its price is the snapshot price');
    assert(company.includes(offer.delivery), 'its delivery window is the snapshot window');
  }

  assert(company.includes('discovered 12'), 'the pipeline counts are the snapshot counts');
  assert(company.includes('paid 1'), 'the paid count is included');
  assert(company.includes('atlas.research — running'), 'open jobs are listed with their status');
  assert(company.includes(snapshot().constraints[0]), 'constraints are listed');
  assert(company.includes(snapshot().source), 'the source is named');
  assert(company.includes(snapshot().asOf), 'the time it was read is named');
});

Deno.test('a missing snapshot is said in words, with no numbers invented', () => {
  const section = promptSections({ company: null, tools: [] }).find((s) => s.id === 'company');
  if (!section) throw new Error('the prompt has no company section');
  const company = section.text;

  assert(company.includes('No company state was loaded'), 'the gap is stated');
  assert(company.includes('ask the owner'), 'the model is told to ask instead of guessing');
  assert(!/\d/.test(company), 'the section carries no number at all');
  assert(!company.toLowerCase().includes('gbp'), 'no price is implied');
});

Deno.test('a partial snapshot says what is missing instead of filling it in', () => {
  const company = sectionText('company');
  const empty = buildSystemPrompt({
    company: snapshot({ offers: [], pipeline: null, openJobs: [], constraints: [] }),
    tools: [],
  });

  assert(company.length > 0, 'the full snapshot renders');
  assert(empty.includes('none configured'), 'no offers is stated, not invented');
  assert(empty.includes('no pipeline snapshot was loaded'), 'no pipeline is stated');
  assert(empty.includes('Open jobs:\n- none'), 'no jobs is stated');
  assert(empty.includes('Constraints:\n- none recorded'), 'no constraints is stated');
});

// ---------------------------------------------------------------------------
// Tool guidance
// ---------------------------------------------------------------------------

Deno.test('every tool in the run is described once, with the risk and the gate', () => {
  const tools = sectionText('tools');

  assert(occurrences(tools, '- send_email (') === 1, 'send_email is listed once');
  assert(occurrences(tools, '- fetch_page (') === 1, 'fetch_page is listed once');
  assert(
    tools.includes('send_email (risk external_send; pauses the run for the owner\'s approval)'),
    'a gated tool says it pauses for an approval',
  );
  assert(
    tools.includes('fetch_page (risk read; runs without approval)'),
    'an ungated read says it runs',
  );
  assert(tools.includes('You have 2 tools, and only these:'), 'the count is the real count');
});

Deno.test('the tool guidance says when to plan, when to ask and how to report', () => {
  const tools = sectionText('tools');

  assert(tools.includes('Plan first'), 'planning is guided');
  assert(tools.includes('more than three steps'), 'the planning threshold is stated');
  assert(tools.includes('Ask the owner instead of guessing'), 'asking is guided');
  assert(tools.includes('cannot approve your own call'), 'the gate is not negotiable');
  assert(tools.includes('what you tried, what stopped it'), 'blockers have a shape');
});

Deno.test('a run with no tools is told so, not handed an empty list', () => {
  const tools = buildSystemPrompt({ company: null, tools: [] });

  assert(
    tools.includes('No tools are available in this run'),
    'the absence is stated in words',
  );
});

// ---------------------------------------------------------------------------
// Output contract and determinism
// ---------------------------------------------------------------------------

Deno.test('the output contract asks for done, blocked and needs owner', () => {
  const output = sectionText('output');

  assert(output.includes('done:'), 'the contract asks for done');
  assert(output.includes('blocked:'), 'the contract asks for blocked');
  assert(output.includes('needs owner:'), 'the contract asks for what the owner must decide');
  assert(output.includes('Never claim work no tool returned'), 'the honesty rule is repeated');
});

Deno.test('the prompt is deterministic for the same inputs', () => {
  const once = buildSystemPrompt({ company: snapshot(), tools: guidance() });
  const twice = buildSystemPrompt({ company: snapshot(), tools: guidance() });
  const other = buildSystemPrompt({ company: null, tools: guidance() });

  assert(once === twice, 'the same snapshot and tools produce the same prompt');
  assert(once !== other, 'a different company state produces a different prompt');
});

// ---------------------------------------------------------------------------
// The loop sends it
// ---------------------------------------------------------------------------

function tool(overrides: Partial<Tool>): Tool {
  return {
    name: 'fetch_page',
    description: 'Read one public page.',
    risk: 'read',
    idempotent: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => ({ ok: true, output: null }),
    ...overrides,
  };
}

function depsFor(tools: Tool[]): { deps: AgentDeps; calls: AgentModelRequest[] } {
  const calls: AgentModelRequest[] = [];
  const store: CostStore = {
    async readDaily() {
      return null;
    },
    async stopRun() {
      throw new Error('a finished run is not stopped');
    },
  };

  const deps: AgentDeps = {
    registry: createToolRegistry(tools),
    store,
    approvals: {
      async request() {
        throw new Error('no approval is expected in this test');
      },
      async load() {
        return null;
      },
    },
    context: {
      async save() {
        throw new Error('no pause is expected in this test');
      },
      async load() {
        return null;
      },
    },
    runs: {
      async load() {
        return { ...run, status: 'running' as const };
      },
      async restart() {
        throw new Error('no resume is expected in this test');
      },
    },
    steps: {
      async logStep() {},
      async finishRun() {},
    },
    model: {
      estimateCents() {
        return 1;
      },
      async call(request) {
        calls.push(request);
        return { ok: true, reply: { text: 'Done: nothing to send.', toolCalls: [], tokensIn: 5, tokensOut: 2 } };
      },
    },
  };

  const run: AgentRun = {
    runId: 'run-1',
    ownerId: 'owner-1',
    goal: 'Draft one outreach email.',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
  };

  return { deps, calls };
}

Deno.test('the loop sends the built prompt, with the company state and the gated tools', async () => {
  const company = snapshot();
  const { deps, calls } = depsFor([
    tool({}),
    tool({
      name: 'send_email',
      description: 'Send one email to one contact.',
      risk: 'external_send',
      idempotent: false,
    }),
  ]);

  const run: AgentRun = {
    runId: 'run-1',
    ownerId: 'owner-1',
    goal: 'Draft one outreach email.',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
  };

  const result = await runAgentLoop({ run, deps, company });
  assert(result.status === 'done', 'the run finishes');

  const sent = calls[0].system;
  const expected = buildSystemPrompt({
    company,
    tools: [
      { name: 'fetch_page', description: 'Read one public page.', risk: 'read', approvalRequired: false },
      {
        name: 'send_email',
        description: 'Send one email to one contact.',
        risk: 'external_send',
        approvalRequired: true,
      },
    ],
  });

  assert(sent === expected, 'the loop sends exactly the prompt built from its inputs');
  assert(sent.includes('Google Business Profile cleanup'), 'the company state reached the model');
  assert(
    sent.includes('send_email (risk external_send; pauses the run for the owner\'s approval)'),
    'the registry\'s gate reached the model',
  );
});

Deno.test('a tool added to the registry appears in the prompt without editing it', async () => {
  const { deps, calls } = depsFor([
    tool({}),
    tool({ name: 'save_note', risk: 'write', description: 'Save one note to the provider memory.' }),
  ]);
  const run: AgentRun = {
    runId: 'run-1',
    ownerId: 'owner-1',
    goal: 'Save one note.',
    status: 'running',
    steps: 0,
    tokensIn: 0,
    tokensOut: 0,
  };

  await runAgentLoop({ run, deps });

  assert(calls[0].system.includes('- save_note (risk write; runs without approval)'), 'the new tool is described');
});
