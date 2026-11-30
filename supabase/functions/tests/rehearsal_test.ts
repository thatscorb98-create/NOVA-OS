import {
  isOwnerGatedStage,
  STAGE_LABELS,
  nextStage,
  placementVerdict,
  REHEARSAL_STAGES,
} from '../_shared/handlers/rehearsal.ts';

/**
 * Phase 1 rehearsal: the pure rules the runner depends on.
 *
 * The staged calls themselves need a live owner account and seed inboxes; these
 * tests pin the logic that must never lie when those are missing.
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
  }
}

Deno.test('rehearsal stages run in the roadmap order', () => {
  const order = [
    'lead',
    'research',
    'verify',
    'draft',
    'send',
    'placement',
    'reply',
    'inbox',
    'draft_reply',
    'quote',
    'checkout',
    'payment',
    'production',
    'qa',
    'delivery',
    'done',
  ];
  assertEquals(REHEARSAL_STAGES.length, order.length, 'stage count');
  order.forEach((stage, index) => {
    assertEquals(REHEARSAL_STAGES[index], stage, `stage ${index}`);
  });
});

Deno.test('every stage has a label for the app', () => {
  for (const stage of REHEARSAL_STAGES) {
    const label = STAGE_LABELS[stage];
    assert(typeof label === 'string' && label.length > 0, `${stage} has no label`);
  }
});

Deno.test('nextStage walks forward and stops at the end', () => {
  assertEquals(nextStage('lead'), 'research', 'lead advances');
  assertEquals(nextStage('delivery'), 'done', 'delivery advances to done');
  assertEquals(nextStage('done'), null, 'done is terminal');
  assertEquals(nextStage('nonsense'), null, 'an unknown stage has no successor');
});

Deno.test('placement is only a pass when both inboxes were seen', () => {
  assertEquals(placementVerdict(null, null), 'waiting', 'nothing recorded yet');
  assertEquals(placementVerdict('inbox', null), 'waiting', 'one inbox missing');
  assertEquals(placementVerdict('inbox', 'spam'), 'pass', 'spam still delivered');
  assertEquals(placementVerdict('inbox', 'missing'), 'fail', 'missing never passes');
  assertEquals(placementVerdict('missing', 'missing'), 'fail', 'both missing fails');
});

Deno.test('the owner-gated stages are the human steps', () => {
  for (const stage of ['placement', 'reply', 'payment']) {
    assertEquals(isOwnerGatedStage(stage), true, `${stage} needs the owner`);
  }
  for (const stage of ['lead', 'research', 'send', 'qa', 'delivery']) {
    assertEquals(isOwnerGatedStage(stage), false, `${stage} is automatic`);
  }
});
