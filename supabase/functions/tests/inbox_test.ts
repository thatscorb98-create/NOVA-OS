import { inboundReplies, replyCandidates, senderAddress } from '../_shared/handlers/inbox.ts';
import type { InboxMessage } from '../_shared/providers/agentmail.ts';

/**
 * Unit tests for the inbox reply loop's rules.
 *
 *   deno test supabase/functions/tests/inbox_test.ts
 *
 * The loop may only attach a reply to our own send through the provider
 * reference, never through the sender address, and it must ignore our own
 * outbound copies and messages without a parent id.
 */

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function message(overrides: Partial<InboxMessage> = {}): InboxMessage {
  return {
    providerMessageId: 'msg_inbound_1',
    inReplyTo: 'msg_outbound_1',
    providerThreadId: 'thread_1',
    from: 'Owner <owner@leedsdental.test>',
    to: ['hello@ourdomain.test'],
    subject: 'Re: quick question',
    text: 'How much for the workshop?',
    receivedAt: '2026-11-29T22:00:00.000Z',
    ...overrides,
  };
}

Deno.test('senderAddress extracts the bare lowercase address', () => {
  assert(senderAddress('Owner <Owner@LeedsDental.test>') === 'owner@leedsdental.test', 'display name parsed');
  assert(senderAddress('  plain@example.com ') === 'plain@example.com', 'bare address parsed');
  assert(senderAddress('') === '', 'empty stays empty');
});

Deno.test('replyCandidates accepts the spellings a provider may return', () => {
  const candidates = replyCandidates('<msg_outbound_1>');
  assert(candidates.includes('msg_outbound_1'), 'bare id present');
  assert(candidates.includes('<msg_outbound_1>'), 'angle form present');
  assert(replyCandidates('') .length === 0, 'empty has no candidates');
});

Deno.test('our own outbound copies are never treated as replies', () => {
  const own = message({ from: 'Our Inbox <hello@ourdomain.test>' });
  const kept = inboundReplies([own, message()], ['hello@ourdomain.test']);
  assert(kept.length === 1, `expected one reply, got ${kept.length}`);
  assert(kept[0].providerMessageId === 'msg_inbound_1', 'the customer reply was kept');
});

Deno.test('a message with no parent id is left alone', () => {
  const orphan = message({ providerMessageId: 'msg_orphan', inReplyTo: '' });
  const kept = inboundReplies([orphan], ['hello@ourdomain.test']);
  assert(kept.length === 0, 'a reply we cannot attach is not recorded');
});

Deno.test('a real reply to one of our sends is kept', () => {
  const kept = inboundReplies([message()], ['hello@ourdomain.test']);
  assert(kept.length === 1, 'the reply survives filtering');
  assert(senderAddress(kept[0].from) === 'owner@leedsdental.test', 'the lead address is parsed');
});
