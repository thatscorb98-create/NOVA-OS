import React, { useCallback, useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

import { Screen } from '@/components/ui/Screen';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { AppText } from '@/components/ui/AppText';
import { NeonButton } from '@/components/ui/NeonButton';
import { StatusDot } from '@/components/ui/Bits';
import { FadeInView } from '@/components/ui/FadeInView';
import * as cloudApi from '@/lib/cloud/api';
import { getSupabase } from '@/lib/cloud/client';
import { AUDIT_STATUS_LABEL, type CloudAuditRun } from '@/lib/cloud/types';
import { colors, spacing } from '@/theme';

/**
 * Autonomy phase 1: the end-to-end rehearsal.
 *
 * The owner starts one run; the worker walks the stages. Wherever a human is
 * needed — checking a seed inbox, replying, paying a Stripe test card — the run
 * stops and says exactly what to do. Placement is entered here because only the
 * owner can open the seed mailbox.
 */

const STAGE_TITLES: Record<string, string> = {
  lead: 'Seed leads',
  research: 'Research',
  verify: 'Verify',
  draft: 'Draft',
  send: 'Send',
  placement: 'Placement',
  reply: 'Reply',
  inbox: 'Inbox poll',
  draft_reply: 'Reply draft',
  quote: 'Quote',
  checkout: 'Test checkout',
  payment: 'Payment',
  production: 'Production',
  qa: 'Quality check',
  delivery: 'Delivery',
  done: 'Report',
};

const CHECK_TONE: Record<string, string> = {
  pass: colors.success,
  fail: colors.danger,
  blocked: colors.amber,
  waiting: colors.cyan,
};

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  autoCapitalize,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  autoCapitalize?: 'none' | 'sentences';
}) {
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="micro" style={{ letterSpacing: 1 }}>
        {label.toUpperCase()}
      </AppText>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textDim}
        autoCapitalize={autoCapitalize ?? 'none'}
        autoCorrect={false}
        style={{
          color: colors.text,
          backgroundColor: colors.panelRaised,
          borderColor: colors.hairline,
          borderWidth: 1,
          borderRadius: 10,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm + 2,
          fontSize: 14,
        }}
      />
    </View>
  );
}

export default function RehearsalScreen() {
  const [domain, setDomain] = useState('');
  const [gmail, setGmail] = useState('');
  const [outlook, setOutlook] = useState('');
  const [run, setRun] = useState<CloudAuditRun | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = getSupabase();
    if (!client) {
      setError('No cloud project is configured.');
      return;
    }
    try {
      const [latest] = await cloudApi.loadRehearsalRuns(client, 1);
      setRun(latest ?? null);
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Run the worker a few times so one tap can advance several automatic stages. */
  const drain = useCallback(async () => {
    const client = getSupabase();
    if (!client) return;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const worker = await cloudApi.runWorker(client, 8);
      if (worker.claimed === 0) break;
    }
    await load();
  }, [load]);

  const start = useCallback(async () => {
    const client = getSupabase();
    if (!client) return;

    setBusy('start');
    setError(null);
    setMessage(null);
    try {
      const created = await cloudApi.startRehearsalRun(client, domain, gmail, outlook);
      setRun(created);
      setMessage('Rehearsal started. The worker is walking the stages.');
      await drain();
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    } finally {
      setBusy(null);
    }
  }, [domain, gmail, outlook, drain]);

  const resume = useCallback(async () => {
    const client = getSupabase();
    if (!client || !run) return;

    setBusy('resume');
    setError(null);
    setMessage(null);
    try {
      await cloudApi.resumeRehearsalRun(client, run.id);
      await drain();
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    } finally {
      setBusy(null);
    }
  }, [run, drain]);

  const place = useCallback(
    async (provider: 'gmail' | 'outlook', placement: 'inbox' | 'spam' | 'missing') => {
      const client = getSupabase();
      if (!client || !run) return;

      setBusy(`place-${provider}`);
      setError(null);
      try {
        await cloudApi.recordRehearsalPlacement(client, run.id, provider, placement);
        setMessage(`${provider} placement recorded as ${placement}.`);
        await load();
      } catch (thrown) {
        setError(cloudApi.describeCloudError(thrown));
      } finally {
        setBusy(null);
      }
    },
    [run, load],
  );

  const checks = run?.checks ?? [];
  const sendPassed = checks.some((entry) => entry.key === 'send' && entry.status === 'pass');
  const placementFor = (provider: 'gmail' | 'outlook'): string | null => {
    const entry = checks.find((check) => check.key === `placement:${provider}`);
    const value = entry?.data?.placement;
    return typeof value === 'string' ? value : null;
  };
  const finished = run ? ['passed', 'failed', 'blocked'].includes(run.status) : false;

  return (
    <Screen
      eyebrow="Rehearsal"
      title="End-to-end test"
      subtitle="Two real sends to your own inboxes, then the whole chain, with nothing faked."
    >
      <FadeInView>
        <SectionHeader label="Start a rehearsal" />
        <Panel>
          <AppText variant="caption">
            Uses your compliance footer and your sending account. Every lead it creates is marked
            as a test, so nothing lands in live metrics. It refuses to start before the sender name
            and postal address are set.
          </AppText>

          <View style={{ marginTop: spacing.md, gap: spacing.md }}>
            <Field
              label="Owner-controlled domain"
              value={domain}
              onChangeText={setDomain}
              placeholder="yourdomain.com"
            />
            <Field label="Gmail seed inbox" value={gmail} onChangeText={setGmail} placeholder="you@gmail.com" />
            <Field
              label="Outlook seed inbox"
              value={outlook}
              onChangeText={setOutlook}
              placeholder="you@outlook.com"
            />
          </View>

          <View style={{ marginTop: spacing.md }}>
            <NeonButton
              label={busy === 'start' ? 'Starting…' : 'Start rehearsal'}
              icon="flask-outline"
              variant="solid"
              onPress={() => void start()}
            />
          </View>
        </Panel>
      </FadeInView>

      {error ? (
        <FadeInView delay={20} style={{ marginTop: spacing.lg }}>
          <Panel accent={colors.danger}>
            <AppText variant="caption" color={colors.danger}>
              {error}
            </AppText>
          </Panel>
        </FadeInView>
      ) : null}

      {message ? (
        <FadeInView delay={20} style={{ marginTop: spacing.lg }}>
          <Panel accent={colors.cyan}>
            <AppText variant="caption">{message}</AppText>
          </Panel>
        </FadeInView>
      ) : null}

      {run ? (
        <FadeInView delay={40} style={{ marginTop: spacing.xxl }}>
          <SectionHeader label="This run" />
          <Panel accent={CHECK_TONE[run.status] ?? colors.hairline}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusDot color={CHECK_TONE[run.status] ?? colors.textDim} size={7} />
              <AppText variant="heading">{AUDIT_STATUS_LABEL[run.status]}</AppText>
            </View>
            <AppText variant="caption" style={{ marginTop: spacing.sm }}>
              Domain {run.lead_domain ?? '—'} · seeds {run.seed_gmail ?? '—'} and{' '}
              {run.seed_outlook ?? '—'}
            </AppText>
            {run.next_action ? (
              <AppText variant="bodyStrong" style={{ marginTop: spacing.sm, fontSize: 13 }}>
                Next: {run.next_action}
              </AppText>
            ) : null}

            <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
              {checks.map((check) => (
                <View key={check.key} style={{ gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                    <StatusDot color={CHECK_TONE[check.status] ?? colors.textDim} size={6} />
                    <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                      {STAGE_TITLES[check.key.replace('placement:', 'placement ')] ??
                        check.key.replace('placement:', 'Placement · ')}
                    </AppText>
                    <AppText variant="micro" color={CHECK_TONE[check.status] ?? colors.textDim}>
                      {check.status.toUpperCase()}
                    </AppText>
                  </View>
                  {check.detail ? (
                    <AppText variant="caption" style={{ paddingLeft: spacing.md + 6 }}>
                      {check.detail}
                    </AppText>
                  ) : null}
                </View>
              ))}
            </View>

            {sendPassed && !finished ? (
              <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
                <AppText variant="micro" style={{ letterSpacing: 1 }}>
                  WHERE DID EACH EMAIL LAND?
                </AppText>
                {(['gmail', 'outlook'] as const).map((provider) => (
                  <View key={provider} style={{ flexDirection: 'row', gap: spacing.xs, flexWrap: 'wrap' }}>
                    <AppText variant="caption" style={{ width: 62 }}>
                      {provider === 'gmail' ? 'Gmail' : 'Outlook'}
                    </AppText>
                    {(['inbox', 'spam', 'missing'] as const).map((placement) => {
                      const active = placementFor(provider) === placement;
                      return (
                        <View key={placement} style={{ flex: 1, minWidth: 84 }}>
                          <NeonButton
                            label={active ? `${placement} ✓` : placement}
                            variant={active ? 'solid' : 'ghost'}
                            onPress={() => void place(provider, placement)}
                          />
                        </View>
                      );
                    })}
                  </View>
                ))}
              </View>
            ) : null}

            {!finished ? (
              <View style={{ marginTop: spacing.md }}>
                <NeonButton
                  label={busy === 'resume' ? 'Continuing…' : 'Continue rehearsal'}
                  icon="play-outline"
                  variant="ghost"
                  onPress={() => void resume()}
                />
              </View>
            ) : null}
          </Panel>
        </FadeInView>
      ) : null}

      <FadeInView delay={80} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="What it proves" />
        <Panel style={{ gap: spacing.sm }}>
          <AppText variant="caption">
            Research, verification, drafting and sending run through the same handlers the loop
            uses, so a pass here is the same code path a real lead takes. The quote, the Stripe test
            checkout, the signed webhook, production, QA and delivery are checked against real rows:
            a stage passes only when the row exists, and anything the owner has not enabled is
            reported as blocked rather than passed.
          </AppText>
        </Panel>
      </FadeInView>
    </Screen>
  );
}
