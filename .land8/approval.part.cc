    assert(h.rows.every((row) => row.kind !== 'tool'), 'no tool step ran before the decision');
  }
});

Deno.test('a read call still runs with no approval at all', async () => {
  const { tool, executed } = recordingTool({
    name: 'read_page',
    risk: 'read',
    inputSchema: { type: 'object' },
  });
  const h = harness({ replies: [callReply('read_page', {}), textReply('Done.')], tools: [tool] });

  const result = await runAgentLoop({ run: h.run, deps: h.deps });

  assert(result.status === 'done', 'the read call does not pause the run');
  assert(executed.length === 1, 'it ran straight away');
  assert(h.requests.length === 0, 'no approval was asked for a read');
});

Deno.test('the registry is what decides which tools pause', () => {
  const registry = createToolRegistry([
    recordingTool().tool,
    recordingTool({ name: 'read_page', risk: 'read' }).tool,
    recordingTool({ name: 'record_payment', risk: 'write', requiresApproval: true }).tool,
  ]);

  assert(registry.approvalFor('send_email').required, 'external_send pauses');
  assert(registry.approvalFor('send_email').risk === 'external_send', 'its risk is reported');
  assert(registry.approvalFor('record_payment').required, 'requiresApproval pauses');
  assert(!registry.approvalFor('read_page').required, 'read does not pause');
  assert(registry.approvalFor('no_such_tool').required === false, 'an unknown tool cannot pause');
});

// ---------------------------------------------------------------------------
// Resuming
// ---------------------------------------------------------------------------

function paused(options: {
  verdict: ApprovalRecord['status'];
  editedInput?: unknown;
  saved?: { messages: AgentMessage[]; nextIdx: number } | null;
  approvals?: ApprovalRecord[];
} = { verdict: 'approved' }) {
  const saved = options.saved === undefined
    ? {
        messages: [
          { role: 'user' as const, content: 'Draft the outreach email for the plumber.' },
          { role: 'assistant' as const, content: 'Calling the tool.' },
        ],
        nextIdx: 2,
      }
    : options.saved;

  const approval: ApprovalRecord = {
    approvalId: 'approval-1',
    status: options.verdict,
    call: { id: 'call-1', name: 'send_email', input: { to: 'owner@example.com' } },
    risk: 'external_send',
    editedInput: options.editedInput ?? null,
  };

  return { saved, approvals: options.approvals ?? [approval] };
}

Deno.test('approving resumes the paused call and the run continues to done', async () => {
  const { tool, executed } = recordingTool();
  const state = paused({ verdict: 'approved' });
  const h = harness({
    replies: [textReply('Sent; the run is done.')],
    tools: [tool],
    saved: state.saved,
    approvals: state.approvals,
    run: { steps: 2 },
    resume: { approvalId: 'approval-1' },
  });

  const result = await runAgentLoop({ run: h.run, deps: h.deps, resume: h.resume });

  assert(result.status === 'done', 'the run resumes and finishes');
  assert(h.restarts === 1, 'the run was moved back to running once');
  assert(executed.length === 1, 'the paused call ran exactly once');
  assert(
    (executed[0].input as { to: string }).to === 'owner@example.com',
    'it ran with the input the model asked for',
  );
  assert(executed[0].approval?.id === 'approval-1', 'it carried the owner approval');
  assert(executed[0].approval?.tool === 'send_email', 'the approval names this exact tool');

  const resumed = h.modelCalls[0];
  assert(resumed.messages.length === 3, 'the stored conversation is loaded and the result appended');
  assert(resumed.messages[2].role === 'tool', 'the tool result is in the context');
  assert(resumed.messages[2].content.includes('sent'), 'the model can see the tool result');
  assert(h.rows.map((row) => row.kind).join(',') === 'tool,model', 'one tool row, then the model step');
});

Deno.test('editing an approval runs the owner\'s input instead of the model\'s', async () => {
