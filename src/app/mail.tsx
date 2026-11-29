import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { AppText } from '@/components/ui/AppText';
import { StatusDot } from '@/components/ui/Bits';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { FormField } from '@/components/ui/FormField';
import { NeonButton } from '@/components/ui/NeonButton';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { Screen } from '@/components/ui/Screen';
import {
  approveOutreachMessage,
  createReplyDraft,
  describeCloudError,
  enqueueSendEmail,
} from '@/lib/cloud/api';
import { getSupabase } from '@/lib/cloud/client';
import {
  OUTREACH_STATUS_LABEL,
  REPLY_INTENT_LABEL,
  type CloudOutreachMessage,
  type CloudReply,
  type OutreachStatus,
  type ReplyIntent,
} from '@/lib/cloud/types';
import { formatRelative } from '@/lib/time';
import { useCloud } from '@/store/cloud-store';
import { colors, radius, spacing } from '@/theme';

type Tab = 'inbox' | 'outbox' | 'drafts';

const TABS: { key: Tab; label: string; icon: 'mail-open-outline' | 'paper-plane-outline' | 'create-outline' }[] = [
  { key: 'inbox', label: 'Inbox', icon: 'mail-open-outline' },
  { key: 'outbox', label: 'Outbox', icon: 'paper-plane-outline' },
  { key: 'drafts', label: 'Drafts', icon: 'create-outline' },
];

function relative(iso: string | null): string {
  if (!iso) return 'never';
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? formatRelative(parsed) : 'unknown';
}

function statusTone(status: OutreachStatus): string {
  switch (status) {
    case 'sent':
      return colors.success;
    case 'replied':
      return colors.emerald;
    case 'approved':
      return colors.cyan;
    case 'failed':
    case 'bounced':
      return colors.danger;
    default:
      return colors.violetBright;
  }
}

function replyText(reply: CloudReply): string {
  const payload = reply.payload;
  if (payload) {
    if (typeof payload.text === 'string' && payload.text.trim()) return payload.text;
    if (typeof payload.extracted_text === 'string' && payload.extracted_text.trim()) {
      return payload.extracted_text;
    }
    if (typeof payload.message === 'string' && payload.message.trim()) return payload.message;
    if (typeof payload.body === 'string' && payload.body.trim()) return payload.body;
    if (payload.message && typeof payload.message === 'object') {
      const nested = payload.message as Record<string, unknown>;
      if (typeof nested.text === 'string' && nested.text.trim()) return nested.text;
      if (typeof nested.extracted_text === 'string' && nested.extracted_text.trim()) {
        return nested.extracted_text;
      }
      if (typeof nested.html === 'string' && nested.html.trim()) {
        return nested.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }
  }
  return reply.detail?.trim() || 'The provider did not include the message body. Open the original email to read it.';
}

function MessageBody({ message, expanded }: { message: CloudOutreachMessage; expanded: boolean }) {
  return (
    <View
      style={{
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.panelBorder,
        backgroundColor: 'rgba(10, 14, 28, 0.9)',
        padding: spacing.md,
      }}
    >
      <AppText variant="caption" style={{ lineHeight: 20 }}>
        {expanded ? message.body : `${message.body.slice(0, 180)}${message.body.length > 180 ? '…' : ''}`}
      </AppText>
    </View>
  );
}

export default function MailScreen() {
  const cloud = useCloud();
  const router = useRouter();

  const [tab, setTab] = useState<Tab>('inbox');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<CloudReply | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const emailOn = cloud.health?.settings?.email_enabled ?? false;
  const account = cloud.emailAccount;

  /** The switch and the sender are two different gates; naming both ends the
   * "it says enabled but Mail says off" confusion: the sender row's `enabled`
   * is the mailbox, and `email_enabled` is the company-wide send switch. */
  const turnEmailOn = async () => {
    setBusy('email');
    setError(null);
    setNotice(null);
    try {
      await cloud.updateSettings({ email_enabled: true });
      setNotice(
        account?.verified
          ? 'Email is on. Every send still passes the daily cap and suppression checks.'
          : 'Email is on, but nothing can send until the sender is confirmed in AgentMail.',
      );
    } catch (thrown) {
      setError(describeCloudError(thrown));
    } finally {
      setBusy(null);
    }
  };
  const inbox = cloud.replies.filter(
    (reply) => reply.kind === 'replied' || reply.kind === 'unsubscribed',
  );
  const outbox = cloud.outreach.filter((message) =>
    ['sent', 'replied', 'failed', 'bounced', 'sending'].includes(message.status),
  );
  const drafts = cloud.outreach.filter((message) => message.status === 'draft');
  const approved = cloud.outreach.filter((message) => message.status === 'approved');

  const originalFor = (messageId: string | null): CloudOutreachMessage | null => {
    if (!messageId) return null;
    return cloud.outreach.find((message) => message.id === messageId) ?? null;
  };

  const subjectFor = (messageId: string | null): string | null =>
    originalFor(messageId)?.subject ?? null;

  const startReply = (reply: CloudReply) => {
    const original = subjectFor(reply.message_id);
    setReplyTo(reply);
    setSubject(original ? `Re: ${original}` : 'Re: your message');
    setBody('');
    setNotice(null);
    setError(null);
  };

  const saveReply = async (alsoQueue: boolean) => {
    if (!replyTo) return;
    const client = getSupabase();
    if (!client) return;

    setBusy(alsoQueue ? 'approve-reply' : 'save-reply');
    setError(null);
    setNotice(null);

    try {
      const id = await createReplyDraft(client, replyTo, subject, body);
      if (alsoQueue) {
        await approveOutreachMessage(client, id);
        await enqueueSendEmail(client, id);
      }
      await cloud.refresh();
      setNotice(
        alsoQueue
          ? 'Reply approved and queued. The worker re-checks the email switch, sender, cap and suppression list before it sends.'
          : 'Reply saved as a draft. Nothing is sent until you approve it.',
      );
      setReplyTo(null);
      setSubject('');
      setBody('');
    } catch (thrown) {
      setError(describeCloudError(thrown));
    } finally {
      setBusy(null);
    }
  };

  const approveDraft = async (message: CloudOutreachMessage, alsoQueue: boolean) => {
    const client = getSupabase();
    if (!client) return;

    setBusy(`${alsoQueue ? 'send' : 'approve'}:${message.id}`);
    setError(null);
    setNotice(null);

    try {
      await approveOutreachMessage(client, message.id);
      if (alsoQueue) await enqueueSendEmail(client, message.id);
      await cloud.refresh();
      setNotice(
        alsoQueue
          ? 'Approved and queued. The worker re-checks every send gate before sending.'
          : 'Approved. It waits for the autopilot to send when email is on.',
      );
    } catch (thrown) {
      setError(describeCloudError(thrown));
    } finally {
      setBusy(null);
    }
  };

  const queueApproved = async (message: CloudOutreachMessage) => {
    const client = getSupabase();
    if (!client) return;

    setBusy(`send:${message.id}`);
    setError(null);
    setNotice(null);

    try {
      await enqueueSendEmail(client, message.id);
      await cloud.refresh();
      setNotice('Queued. The worker re-checks every send gate before sending.');
    } catch (thrown) {
      setError(describeCloudError(thrown));
    } finally {
      setBusy(null);
    }
  };

  if (!cloud.session) {
    return (
      <Screen eyebrow="Nova OS" title="Mail" subtitle="Inbox, outbox and approval queue.">
        <Panel accent={colors.amber}>
          <EmptyState
            icon="lock-closed-outline"
            title="Sign in to the cloud"
            body="Mail lives in your owner-protected Supabase rows. Sign in on the Cloud screen."
            actionLabel="Open cloud"
            onAction={() => router.push('/cloud')}
          />
        </Panel>
      </Screen>
    );
  }

  return (
    <Screen
      eyebrow="Nova OS"
      title="Mail"
      subtitle="Read replies, review drafts and control what leaves the company."
      scroll={false}
    >
      <KeyboardAwareScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: spacing.xl,
          paddingBottom: spacing.xxxl,
          gap: spacing.lg,
        }}
        keyboardShouldPersistTaps="handled"
        bottomOffset={24}
        showsVerticalScrollIndicator={false}
      >
        <FadeInView>
          <Panel accent={emailOn ? colors.cyan : colors.amber}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusDot color={emailOn ? colors.cyan : colors.amber} size={7} />
              <AppText variant="heading">{emailOn ? 'EMAIL ON' : 'EMAIL OFF'}</AppText>
            </View>
            <AppText variant="caption" style={{ marginTop: spacing.sm }}>
              {emailOn
                ? 'Sending is switched on. Every send still passes the sender, daily cap and suppression checks.'
                : 'You can read and approve mail here. Nothing sends until the email switch is on and a sender is confirmed.'}
            </AppText>
            <AppText variant="micro" style={{ marginTop: spacing.sm, letterSpacing: 0.4 }}>
              {`EMAIL SWITCH ${emailOn ? 'ON' : 'OFF'}`}
            </AppText>
            <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
              {account
                ? `SENDER ${account.from_email ?? 'unset'} · ${account.verified ? 'CONFIRMED' : 'NOT CONFIRMED'} · MAILBOX ${account.enabled ? 'ENABLED' : 'DISABLED'}`
                : 'NO AGENTMAIL SENDER IS SET UP YET'}
            </AppText>
            {!emailOn ? (
              <AppText variant="micro" style={{ letterSpacing: 0.4, color: colors.amber }}>
                MAILBOX ENABLED IS NOT THE SAME AS THE EMAIL SWITCH. THE SWITCH IS THE COMPANY GATE.
              </AppText>
            ) : null}
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label="Providers"
                  icon="key-outline"
                  variant="ghost"
                  onPress={() => router.push('/providers')}
                />
              </View>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label="Outreach"
                  icon="send-outline"
                  variant="ghost"
                  onPress={() => router.push('/outreach')}
                />
              </View>
            </View>
            {!emailOn ? (
              <View style={{ marginTop: spacing.sm }}>
                <NeonButton
                  label="Turn email on"
                  icon="mail-unread-outline"
                  onPress={() => void turnEmailOn()}
                  loading={busy === 'email'}
                />
              </View>
            ) : null}
          </Panel>
        </FadeInView>

        <View style={{ flexDirection: 'row', gap: spacing.xs }}>
          {TABS.map((item) => {
            const count =
              item.key === 'inbox'
                ? inbox.length
                : item.key === 'outbox'
                  ? outbox.length
                  : drafts.length + approved.length;
            return (
              <Pressable
                key={item.key}
                onPress={() => {
                  setTab(item.key);
                  setReplyTo(null);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === item.key }}
                style={({ pressed }) => ({
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  paddingVertical: 9,
                  borderRadius: radius.pill,
                  borderWidth: 1,
                  borderColor: tab === item.key ? `${colors.cyan}88` : colors.hairline,
                  backgroundColor:
                    tab === item.key ? 'rgba(34, 211, 238, 0.12)' : 'rgba(255,255,255,0.015)',
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <Ionicons
                  name={item.icon}
                  size={13}
                  color={tab === item.key ? colors.cyan : colors.textMuted}
                />
                <AppText
                  variant="micro"
                  style={{
                    color: tab === item.key ? colors.cyan : colors.textMuted,
                    letterSpacing: 0.8,
                  }}
                >
                  {item.label.toUpperCase()} {count}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        {replyTo ? (
          <FadeInView>
            <Panel accent={colors.cyan} style={{ gap: spacing.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <AppText variant="heading" style={{ flex: 1 }}>
                  Reply
                </AppText>
                <Pressable onPress={() => setReplyTo(null)} hitSlop={8}>
                  <AppText variant="micro" style={{ color: colors.textMuted }}>
                    CLOSE
                  </AppText>
                </Pressable>
              </View>
              <AppText variant="caption">
                {`To ${originalFor(replyTo.message_id)?.to_email ?? 'the sender'} · this creates a new draft, never a direct send.`}
              </AppText>
              <FormField
                label="Subject"
                value={subject}
                onChangeText={setSubject}
                maxLength={180}
                autoCapitalize="sentences"
              />
              <FormField
                label="Reply"
                value={body}
                onChangeText={setBody}
                placeholder="Write the answer you want to send…"
                multiline
                maxLength={4000}
              />
              <NeonButton
                label={busy === 'approve-reply' ? 'Approving…' : 'Approve & queue send'}
                icon="send-outline"
                onPress={() => void saveReply(true)}
                loading={busy === 'approve-reply'}
                disabled={Boolean(busy) || !subject.trim() || !body.trim()}
              />
              <NeonButton
                label={busy === 'save-reply' ? 'Saving…' : 'Save draft only'}
                icon="save-outline"
                variant="ghost"
                onPress={() => void saveReply(false)}
                loading={busy === 'save-reply'}
                disabled={Boolean(busy) || !subject.trim() || !body.trim()}
              />
            </Panel>
          </FadeInView>
        ) : null}

        {notice ? (
          <Panel accent={colors.success}>
            <AppText variant="caption">{notice}</AppText>
          </Panel>
        ) : null}

        {error ? (
          <Panel accent={colors.danger}>
            <AppText variant="caption" style={{ color: colors.danger }}>
              {error}
            </AppText>
          </Panel>
        ) : null}

        {tab === 'inbox' ? (
          <FadeInView>
            <SectionHeader label={`Inbox · ${inbox.length}`} />
            <Panel padded={false}>
              {inbox.length === 0 ? (
                <View style={{ padding: spacing.lg }}>
                  <EmptyState
                    compact
                    icon="mail-open-outline"
                    title="No replies yet"
                    body="AgentMail's webhook records a reply here only after a real customer answers an email NOVA sent."
                  />
                </View>
              ) : (
                inbox.map((reply, index) => {
                  const intent = (reply.intent ?? 'other') as ReplyIntent;
                  const tone =
                    intent === 'unsubscribe' || intent === 'not_interested'
                      ? colors.danger
                      : intent === 'question' || intent === 'interested'
                        ? colors.cyan
                        : colors.textMuted;
                  const text = replyText(reply);
                  const opened = expanded === `reply:${reply.id}`;
                  return (
                    <View
                      key={reply.id}
                      style={{
                        paddingHorizontal: spacing.lg,
                        paddingVertical: spacing.md,
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderTopColor: colors.hairline,
                        gap: spacing.sm,
                      }}
                    >
                      <Pressable
                        onPress={() => setExpanded(opened ? null : `reply:${reply.id}`)}
                        style={{ gap: 3 }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                          <AppText
                            variant="bodyStrong"
                            style={{ flex: 1, fontSize: 13.5 }}
                            numberOfLines={1}
                          >
                            {subjectFor(reply.message_id) ?? 'Customer reply'}
                          </AppText>
                          <AppText variant="micro" style={{ color: tone }}>
                            {REPLY_INTENT_LABEL[intent]}
                          </AppText>
                        </View>
                        <AppText variant="micro" numberOfLines={1} style={{ letterSpacing: 0.3 }}>
                          {`${reply.kind.toUpperCase()} · ${relative(reply.created_at)}`}
                        </AppText>
                        <AppText variant="caption" numberOfLines={opened ? undefined : 3}>
                          {text}
                        </AppText>
                      </Pressable>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                        {intent !== 'unsubscribe' ? (
                          <Pressable onPress={() => startReply(reply)} hitSlop={8}>
                            <AppText variant="micro" style={{ color: colors.cyan, letterSpacing: 0.6 }}>
                              REPLY
                            </AppText>
                          </Pressable>
                        ) : (
                          <AppText variant="micro" style={{ color: colors.danger, letterSpacing: 0.4 }}>
                            OPTED OUT · DO NOT CONTACT
                          </AppText>
                        )}
                        <View style={{ flex: 1 }} />
                        <Pressable
                          onPress={() => router.push('/pipeline')}
                          hitSlop={8}
                        >
                          <AppText variant="micro" style={{ color: colors.textMuted }}>
                            PIPELINE
                          </AppText>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}
            </Panel>
          </FadeInView>
        ) : null}

        {tab === 'outbox' ? (
          <FadeInView>
            <SectionHeader label={`Outbox · ${outbox.length}`} />
            <Panel padded={false}>
              {outbox.length === 0 ? (
                <View style={{ padding: spacing.lg }}>
                  <EmptyState
                    compact
                    icon="paper-plane-outline"
                    title="Nothing sent yet"
                    body="Sent and replied messages appear here with the provider's real status."
                  />
                </View>
              ) : (
                outbox.map((message, index) => {
                  const opened = expanded === `out:${message.id}`;
                  return (
                    <View
                      key={message.id}
                      style={{
                        paddingHorizontal: spacing.lg,
                        paddingVertical: spacing.md,
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderTopColor: colors.hairline,
                        gap: spacing.sm,
                      }}
                    >
                      <Pressable
                        onPress={() => setExpanded(opened ? null : `out:${message.id}`)}
                        style={{ gap: 3 }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                          <AppText
                            variant="bodyStrong"
                            style={{ flex: 1, fontSize: 13.5 }}
                            numberOfLines={1}
                          >
                            {message.subject}
                          </AppText>
                          <AppText variant="micro" style={{ color: statusTone(message.status) }}>
                            {OUTREACH_STATUS_LABEL[message.status]}
                          </AppText>
                        </View>
                        <AppText variant="micro" numberOfLines={1} style={{ letterSpacing: 0.3 }}>
                          {`TO ${message.to_email} · ${relative(message.sent_at ?? message.created_at)}`}
                        </AppText>
                      </Pressable>
                      <MessageBody message={message} expanded={opened} />
                      {message.failed_reason ? (
                        <AppText variant="micro" style={{ color: colors.danger, letterSpacing: 0 }}>
                          {message.failed_reason}
                        </AppText>
                      ) : null}
                    </View>
                  );
                })
              )}
            </Panel>
          </FadeInView>
        ) : null}

        {tab === 'drafts' ? (
          <FadeInView style={{ gap: spacing.lg }}>
            <View>
              <SectionHeader label={`Waiting for approval · ${drafts.length}`} />
              <Panel padded={false}>
                {drafts.length === 0 ? (
                  <View style={{ padding: spacing.lg }}>
                    <EmptyState
                      compact
                      icon="create-outline"
                      title="No drafts waiting"
                      body="ECHO and CLOSER write drafts from stored facts. They wait here until you approve them."
                      actionLabel="Open outreach"
                      onAction={() => router.push('/outreach')}
                    />
                  </View>
                ) : (
                  drafts.map((message, index) => {
                    const opened = expanded === `draft:${message.id}`;
                    return (
                      <View
                        key={message.id}
                        style={{
                          paddingHorizontal: spacing.lg,
                          paddingVertical: spacing.md,
                          borderTopWidth: index === 0 ? 0 : 1,
                          borderTopColor: colors.hairline,
                          gap: spacing.sm,
                        }}
                      >
                        <Pressable
                          onPress={() => setExpanded(opened ? null : `draft:${message.id}`)}
                          style={{ gap: 3 }}
                        >
                          <AppText
                            variant="bodyStrong"
                            style={{ flex: 1, fontSize: 13.5 }}
                            numberOfLines={1}
                          >
                            {message.subject}
                          </AppText>
                          <AppText variant="micro" numberOfLines={1} style={{ letterSpacing: 0.3 }}>
                            {`TO ${message.to_email} · DRAFTED ${relative(message.created_at)}`}
                          </AppText>
                          <AppText variant="caption" numberOfLines={opened ? undefined : 2}>
                            {message.body}
                          </AppText>
                        </Pressable>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                          <Pressable
                            onPress={() => void approveDraft(message, false)}
                            disabled={Boolean(busy)}
                            style={({ pressed }) => ({ opacity: busy ? 0.5 : pressed ? 0.7 : 1 })}
                          >
                            <AppText variant="micro" style={{ color: colors.violetBright }}>
                              {busy === `approve:${message.id}` ? 'APPROVING' : 'APPROVE'}
                            </AppText>
                          </Pressable>
                          <Pressable
                            onPress={() => void approveDraft(message, true)}
                            disabled={Boolean(busy)}
                            style={({ pressed }) => ({ opacity: busy ? 0.5 : pressed ? 0.7 : 1 })}
                          >
                            <AppText variant="micro" style={{ color: colors.cyan }}>
                              {busy === `send:${message.id}` ? 'QUEUEING' : 'APPROVE & QUEUE SEND'}
                            </AppText>
                          </Pressable>
                        </View>
                      </View>
                    );
                  })
                )}
              </Panel>
            </View>

            <View>
              <SectionHeader label={`Approved waiting to send · ${approved.length}`} />
              <Panel padded={false}>
                {approved.length === 0 ? (
                  <View style={{ padding: spacing.lg }}>
                    <AppText variant="caption">
                      Approved drafts wait here. With autopilot running, the scheduler sends them when
                      email is on and every gate passes.
                    </AppText>
                  </View>
                ) : (
                  approved.map((message, index) => (
                    <View
                      key={message.id}
                      style={{
                        paddingHorizontal: spacing.lg,
                        paddingVertical: spacing.md,
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderTopColor: colors.hairline,
                        gap: 3,
                      }}
                    >
                      <AppText variant="bodyStrong" style={{ fontSize: 13.5 }} numberOfLines={1}>
                        {message.subject}
                      </AppText>
                      <AppText variant="micro" numberOfLines={1} style={{ letterSpacing: 0.3 }}>
                        {`TO ${message.to_email} · APPROVED ${relative(message.approved_at)}`}
                      </AppText>
                      <Pressable
                        onPress={() => void queueApproved(message)}
                        disabled={Boolean(busy)}
                        style={({ pressed }) => ({ opacity: busy ? 0.5 : pressed ? 0.7 : 1, paddingTop: 2 })}
                      >
                        <AppText variant="micro" style={{ color: colors.cyan }}>
                          {busy === `send:${message.id}` ? 'QUEUEING' : 'QUEUE SEND NOW'}
                        </AppText>
                      </Pressable>
                    </View>
                  ))
                )}
              </Panel>
            </View>
          </FadeInView>
        ) : null}

        <Panel>
          <AppText variant="caption">
            Replies are recorded only from AgentMail&apos;s webhook. NOVA never invents an inbox
            message. Approving a draft does not bypass the email switch, daily cap, suppression list or
            sender confirmation.
          </AppText>
        </Panel>
      </KeyboardAwareScrollView>
    </Screen>
  );
}
