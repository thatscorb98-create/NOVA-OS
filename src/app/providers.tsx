import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, Switch, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';

import { AppText } from '@/components/ui/AppText';
import { Chip, StatusDot } from '@/components/ui/Bits';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { FormField } from '@/components/ui/FormField';
import { NeonButton } from '@/components/ui/NeonButton';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { Screen } from '@/components/ui/Screen';
import {
  enqueueInboxCheck,
  loadEmailAllowance,
  loadSendRamp,
  saveEmailAccount,
} from '@/lib/cloud/api';
import type { CloudEmailAllowance, CloudSendRamp } from '@/lib/cloud/types';
import { getSupabase } from '@/lib/cloud/client';
import { getCloudConfig } from '@/lib/cloud/config';
import { formatRelative } from '@/lib/time';
import { useCloud } from '@/store/cloud-store';
import { colors, radius, spacing } from '@/theme';

interface ProviderHealth {
  ok: boolean;
  configured?: {
    database?: boolean;
    cronSecret?: boolean;
    agentmail?: boolean;
    stripe?: boolean;
    stripeWebhook?: boolean;
    search?: boolean;
  };
  worker?: { alive: boolean; last_seen_at: string | null } | null;
}

function openUrl(url: string) {
  Linking.openURL(url).catch(() => {});
}

/**
 * 32 random bytes as lowercase hex, the same shape `openssl rand -hex 32`
 * produces, so a phone can make a WORKER_SECRET without a terminal.
 */
function randomSecret(): string {
  return Array.from(Crypto.getRandomBytes(32), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

/**
 * Outbound limits and the reply inbox.
 *
 * The numbers come from `email_send_allowance` on the server — the same function
 * the send gate reads — so this panel cannot show room that the gate would
 * refuse. Setting a limit writes company settings; the caps apply immediately.
 */
function OutboundControls() {
  const cloud = useCloud();
  const [allowance, setAllowance] = useState<CloudEmailAllowance | null>(null);
  const [sendRamp, setSendRamp] = useState<CloudSendRamp | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const client = getSupabase();
    if (!client) return;
    try {
      setAllowance(await loadEmailAllowance(client));
    } catch {
      setAllowance(null);
    }
    try {
      setSendRamp(await loadSendRamp(client));
    } catch {
      setSendRamp(null);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, cloud.session, cloud.jobs.length]);

  const setCap = async (patch: { daily_email_cap?: number; weekly_email_cap?: number }) => {
    setBusy('cap');
    setNote(null);
    const result = await cloud.updateSettings(patch);
    setBusy(null);
    if (!result.ok) {
      setNote(result.error ?? 'Could not save the limit.');
      return;
    }
    setNote(
      patch.weekly_email_cap !== undefined
        ? `Weekly limit saved: ${patch.weekly_email_cap}.`
        : `Daily limit saved: ${patch.daily_email_cap}.`,
    );
    await reload();
  };

  /**
   * The ramp is opt-in. With it on, the daily cap is the lower of the owner's
   * number and the step the send history has earned: 5, then 10, then 20.
   */
  const setRampEnabled = async (enabled: boolean) => {
    setBusy('ramp');
    setNote(null);
    const result = await cloud.updateSettings({ email_ramp_enabled: enabled });
    setBusy(null);
    if (!result.ok) {
      setNote(result.error ?? 'Could not save the ramp setting.');
      return;
    }
    setNote(
      enabled
        ? 'Ramp on. The daily cap is now the lower of your cap and the ramp step, which rises with clean days.'
        : 'Ramp off. Your daily cap applies as typed.',
    );
    await reload();
  };

  const checkInbox = async () => {
    const client = getSupabase();
    if (!client) {
      setNote('No cloud project is configured.');
      return;
    }
    setBusy('inbox');
    setNote(null);
    try {
      await enqueueInboxCheck(client);
      setNote('Inbox check queued. The worker records any new reply within a minute.');
      await cloud.refresh();
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const lastCheck = cloud.events.find((event) => event.kind === 'closer.check_inbox');

  return (
    <FadeInView delay={60} style={{ marginTop: spacing.lg }}>
      <SectionHeader label="Outbound limits and inbox" />
      <Panel accent={allowance?.allowed ? colors.success : colors.amber} style={{ gap: spacing.sm }}>
        <AppText variant="caption">
          Two hard limits are enforced on the server before any email leaves: a daily cap and a
          rolling seven-day cap. Pausing email, or the whole company, blocks every send regardless.
        </AppText>

        <StatusLine
          label="Today"
          ok={Boolean(allowance?.remainingToday)}
          detail={
            allowance
              ? `${allowance.sentToday} sent · ${allowance.remainingToday} left of ${allowance.dailyCap}`
              : 'Sign in to read the send allowance.'
          }
        />
        <StatusLine
          label="Last 7 days"
          ok={Boolean(allowance?.remainingThisWeek)}
          detail={
            allowance
              ? `${allowance.sentThisWeek} sent · ${allowance.remainingThisWeek} left of ${allowance.weeklyCap}`
              : 'No allowance read yet.'
          }
        />
        <AppText
          variant="micro"
          style={{ letterSpacing: 0.3, color: allowance?.allowed ? colors.success : colors.amber }}
        >
          {allowance
            ? allowance.allowed
              ? 'SENDING ALLOWED BY THE GATES (mode and account checks still apply)'
              : (allowance.reason ?? 'SENDING BLOCKED').toUpperCase()
            : 'ALLOWANCE UNKNOWN'}
        </AppText>

        <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
          DAILY EMAIL CAP
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
          {[10, 20, 40].map((value) => (
            <Chip
              key={`daily-${value}`}
              label={String(value)}
              color={colors.cyan}
              active={allowance?.dailyCap === value}
              onPress={() => void setCap({ daily_email_cap: value })}
            />
          ))}
        </View>

        <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
          WEEKLY EMAIL CAP (ROLLING 7 DAYS)
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
          {[50, 100, 200].map((value) => (
            <Chip
              key={`weekly-${value}`}
              label={String(value)}
              color={colors.violet}
              active={allowance?.weeklyCap === value}
              onPress={() => void setCap({ weekly_email_cap: value })}
            />
          ))}
        </View>

        <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
          CONTROLLED SENDING RAMP
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
          <Chip
            label="Ramp on"
            color={colors.emerald}
            active={Boolean(sendRamp?.enabled)}
            onPress={() => void setRampEnabled(true)}
          />
          <Chip
            label="Ramp off"
            color={colors.textDim}
            active={!sendRamp?.enabled}
            onPress={() => void setRampEnabled(false)}
          />
        </View>
        <StatusLine
          label="Ramp step"
          ok={Boolean(sendRamp?.cleanDays)}
          detail={
            sendRamp
              ? `${sendRamp.step}/day · ${sendRamp.cleanDays} clean day(s) · ${sendRamp.approvedSends} approved send(s)`
              : 'No ramp read yet.'
          }
        />
        <AppText
          variant="micro"
          style={{ letterSpacing: 0.3, color: sendRamp?.autoSendReady ? colors.success : colors.amber }}
        >
          {sendRamp
            ? sendRamp.autoSendReady
              ? 'AUTO-SEND MAY BE ARMED: 50 APPROVED SENDS, NO OVERRIDE, A CLEAN BREAKER'
              : `AUTO-SEND LOCKED BY THE SERVER · NEEDS ${sendRamp.missing.join(', ').toUpperCase()}`
            : 'AUTO-SEND READINESS UNKNOWN'}
        </AppText>

        <StatusLine
          label="Deliverability (30 days)"
          ok={!allowance?.breaker?.tripped}
          detail={
            allowance?.breaker
              ? `${(allowance.breaker.bounceRate * 100).toFixed(1)}% bounced of ${allowance.breaker.samples} sends · ${allowance.breaker.bounces} bounce(s) · ${allowance.breaker.complaints} complaint(s)`
              : 'No deliverability read yet.'
          }
        />
        {allowance?.breaker?.tripped ? (
          <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.amber }}>
            SENDING IS AUTO-PAUSED. A bounce rate over 3% (with 10 or more sends) or any spam
            complaint pauses every send until the 30-day window clears.
          </AppText>
        ) : null}

        <StatusLine
          label="Reply inbox"
          ok={Boolean(lastCheck)}
          detail={
            lastCheck
              ? `Last check ${formatRelative(Date.parse(lastCheck.created_at))} · ${lastCheck.message}`
              : 'No inbox check has run yet. A reply is recorded by the webhook, or by this poll.'
          }
        />
        <NeonButton
          label={busy === 'inbox' ? 'Queuing' : 'Check inbox now'}
          icon="mail-unread-outline"
          variant="ghost"
          onPress={() => void checkInbox()}
          loading={busy === 'inbox'}
        />

        {note ? (
          <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.cyanBright }}>
            {note}
          </AppText>
        ) : null}
      </Panel>
    </FadeInView>
  );
}

function StatusLine({
  label,
  ok,
  detail,
}: {
  label: string;
  ok: boolean;
  detail: string;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: spacing.sm,
        paddingVertical: spacing.sm,
      }}
    >
      <StatusDot color={ok ? colors.success : colors.amber} size={6} />
      <View style={{ flex: 1, gap: 1 }}>
        <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
          {label}
        </AppText>
        <AppText variant="micro" style={{ letterSpacing: 0, color: colors.textMuted }}>
          {detail}
        </AppText>
      </View>
      <AppText variant="micro" style={{ color: ok ? colors.success : colors.amber }}>
        {ok ? 'READY' : 'NEEDED'}
      </AppText>
    </View>
  );
}

export default function ProvidersScreen() {
  const cloud = useCloud();
  const router = useRouter();

  const config = getCloudConfig();
  const projectRef = (() => {
    try {
      return new URL(config.url).hostname.split('.')[0] ?? '';
    } catch {
      return '';
    }
  })();
  const secretsUrl = projectRef
    ? `https://supabase.com/dashboard/project/${projectRef}/settings/functions`
    : 'https://supabase.com/dashboard';
  const webhookUrl = config.url ? `${config.url}/functions/v1/stripe-webhook` : '';
  const inboxWebhookUrl = config.url ? `${config.url}/functions/v1/webhook` : '';
  const repoUrl = 'https://github.com/thatscorb98-create/NOVA-OS';
  const githubSecretUrl = `${repoUrl}/settings/secrets/actions/new`;
  const deployWorkflowUrl = `${repoUrl}/actions/workflows/supabase-deploy.yml`;

  const [providerHealth, setProviderHealth] = useState<ProviderHealth | null>(null);
  const [probe, setProbe] = useState(0);
  const [fromName, setFromName] = useState('');
  const [fromEmail, setFromEmail] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [inboxId, setInboxId] = useState('');
  const [verified, setVerified] = useState(false);
  const [senderEnabled, setSenderEnabled] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workerSecret, setWorkerSecret] = useState<string | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);

  const account = cloud.emailAccount;
  const emailOn = cloud.health?.settings?.email_enabled ?? false;
  const paymentsOn = cloud.health?.settings?.payments_live ?? false;
  const liveMode = cloud.health?.settings?.stripe_live_mode ?? false;
  const worker = cloud.health?.worker;

  useEffect(() => {
    if (!config.url) return;
    let alive = true;
    void fetch(`${config.url}/functions/v1/health`, { headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: ProviderHealth | null) => {
        if (alive) setProviderHealth(payload);
      })
      .catch(() => {
        if (alive) setProviderHealth(null);
      });
    return () => {
      alive = false;
    };
  }, [config.url, probe]);

  useEffect(() => {
    if (!account) return;
    setFromName(account.from_name ?? '');
    setFromEmail(account.from_email ?? '');
    setReplyTo(account.reply_to ?? '');
    setInboxId(account.inbox_id ?? '');
    setVerified(account.verified);
    setSenderEnabled(account.enabled);
  }, [account]);

  const configured = providerHealth?.configured;
  const agentmailReady = Boolean(configured?.agentmail);
  const stripeReady = Boolean(configured?.stripe);
  const stripeWebhookReady = Boolean(configured?.stripeWebhook);
  // A paused company is a third state: the secret and the worker can both be
  // healthy while every cycle is recorded as "paused" and nothing runs.
  const autonomyMode = cloud.health?.settings?.autonomy_mode ?? 'paused';
  const autopilotPaused = autonomyMode === 'paused';
  const autopilotReady = Boolean(configured?.cronSecret) && Boolean(worker?.alive);
  const autopilotLive = autopilotReady && !autopilotPaused;
  const searchReady = Boolean(configured?.search);

  const saveSender = async () => {
    const client = getSupabase();
    if (!client) return;
    setBusy('sender');
    setError(null);
    setNotice(null);
    try {
      await saveEmailAccount(client, {
        from_name: fromName,
        from_email: fromEmail,
        reply_to: replyTo,
        inbox_id: inboxId,
        verified,
        enabled: senderEnabled,
      });
      await cloud.refresh();
      setNotice(
        'Sender saved. A send still needs the Supabase AgentMail key, the email switch and every gate.',
      );
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : 'Could not save the sender.');
    } finally {
      setBusy(null);
    }
  };

  const setEmailSwitch = async (value: boolean) => {
    setBusy('email');
    setError(null);
    setNotice(null);
    try {
      await cloud.updateSettings({ email_enabled: value });
      setNotice(value ? 'Email switched on. Every send still passes the gates.' : 'Email switched off.');
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : 'Could not change the email switch.');
    } finally {
      setBusy(null);
    }
  };

  const setPaymentsSwitch = async (value: boolean) => {
    setBusy('payments');
    setError(null);
    setNotice(null);
    try {
      await cloud.updateSettings({ payments_live: value, ...(value ? {} : { stripe_live_mode: false }) });
      setNotice(value ? 'Payments switched on. Live mode is still separate.' : 'Payments switched off.');
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : 'Could not change the payments switch.');
    } finally {
      setBusy(null);
    }
  };

  const setLive = async (value: boolean) => {
    setBusy('live');
    setError(null);
    setNotice(null);
    try {
      await cloud.updateSettings({ stripe_live_mode: value });
      setNotice(
        value
          ? 'Live mode is on. A real card can be charged after an accepted quote.'
          : 'Live mode is off. Checkout stays in Stripe test mode.',
      );
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : 'Could not change live mode.');
    } finally {
      setBusy(null);
    }
  };

  const generateSecret = () => {
    setWorkerSecret(randomSecret());
    setSecretCopied(false);
    setError(null);
  };

  const copySecret = async () => {
    if (!workerSecret) return;
    try {
      await Clipboard.setStringAsync(workerSecret);
      setSecretCopied(true);
      setError(null);
    } catch {
      setError('Could not copy. Long-press the value above and copy it by hand.');
    }
  };

  if (!cloud.configured) {
    return (
      <Screen eyebrow="Nova OS" title="Providers" subtitle="Connect the services NOVA uses.">
        <Panel accent={colors.amber}>
          <EmptyState
            icon="cloud-offline-outline"
            title="Connect Supabase first"
            body="Provider keys live inside your Supabase project. Connect the project, then come back."
            actionLabel="Cloud setup"
            onAction={() => router.push('/cloud-setup')}
          />
        </Panel>
      </Screen>
    );
  }

  return (
    <Screen
      eyebrow="Nova OS"
      title="Providers"
      subtitle="Server-side connections. Keys never live on this phone."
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
          <Panel style={{ gap: spacing.sm }}>
            <AppText variant="caption">
              NOVA reads its provider keys from Supabase function secrets. This screen checks which
              keys exist and lets you set the sender identity and feature switches. It never asks for a
              provider key and never stores one; the scheduler secret it can generate is shown once
              and never saved.
            </AppText>
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label="Supabase secrets"
                  icon="key-outline"
                  variant="ghost"
                  onPress={() => openUrl(secretsUrl)}
                />
              </View>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label={probe ? 'Checking' : 'Re-check'}
                  icon="refresh-outline"
                  variant="ghost"
                  onPress={() => setProbe((value) => value + 1)}
                />
              </View>
            </View>
          </Panel>
        </FadeInView>

        <FadeInView delay={40}>
          <SectionHeader label="Autopilot" />
          <Panel accent={autopilotLive ? colors.success : colors.amber} style={{ gap: spacing.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusDot color={autopilotLive ? colors.success : colors.amber} size={7} />
              <AppText variant="heading">
                {autopilotPaused
                  ? 'AUTOPILOT PAUSED'
                  : autopilotReady
                    ? 'AUTOPILOT RUNNING'
                    : 'AUTOPILOT NEEDS A TICK'}
              </AppText>
            </View>
            <AppText variant="caption">
              The scheduler queues one company cycle, drains the worker and continues while this phone
              is closed. The included GitHub Actions workflow calls it every five minutes.
            </AppText>
            <StatusLine
              label="Worker heartbeat"
              ok={Boolean(worker?.alive)}
              detail={
                worker
                  ? `${worker.alive ? 'Alive' : 'Stale'} · last seen ${
                      worker.last_seen_at ? formatRelative(Date.parse(worker.last_seen_at)) : 'never'
                    }`
                  : 'The worker has not been seen yet.'
              }
            />
            <StatusLine
              label="Scheduler secret"
              ok={Boolean(configured?.cronSecret)}
              detail="WORKER_SECRET must exist in Supabase and in GitHub Secrets with the same value."
            />
            <StatusLine
              label="Company mode"
              ok={!autopilotPaused}
              detail={
                autopilotPaused
                  ? 'Paused — the scheduler queues a cycle and the cycle records "paused" without doing work.'
                  : `${
                      autonomyMode.charAt(0).toUpperCase() + autonomyMode.slice(1)
                    } · cycles do work unless a gate stops them.`
              }
            />
            {autopilotPaused ? (
              <NeonButton
                label="Resume autopilot (Intelligence)"
                icon="play-outline"
                onPress={() => void cloud.setMode('intelligence')}
                loading={cloud.busy === 'mode'}
              />
            ) : null}

            <View
              style={{
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.panelBorder,
                backgroundColor: 'rgba(10, 14, 28, 0.9)',
                padding: spacing.md,
                gap: spacing.sm,
              }}
            >
              <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                GENERATE WORKER_SECRET
              </AppText>
              {workerSecret ? (
                <>
                  <AppText variant="body" selectable style={{ letterSpacing: 0.4, color: colors.cyanBright }}>
                    {workerSecret}
                  </AppText>
                  <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                    <View style={{ flex: 1 }}>
                      <NeonButton
                        label={secretCopied ? 'Copied' : 'Copy secret'}
                        icon="copy-outline"
                        onPress={() => void copySecret()}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <NeonButton
                        label="New value"
                        icon="refresh-outline"
                        variant="ghost"
                        onPress={generateSecret}
                      />
                    </View>
                  </View>
                  <AppText variant="micro" style={{ letterSpacing: 0, color: colors.amber }}>
                    SHOWN ONCE. NOT SAVED ON THIS PHONE — COPY IT BEFORE YOU LEAVE THIS SCREEN.
                  </AppText>
                </>
              ) : (
                <>
                  <AppText variant="caption">
                    A phone has no openssl. Generate the 64-character value here and paste the same one
                    into all three places below.
                  </AppText>
                  <NeonButton
                    label="Generate scheduler secret"
                    icon="key-outline"
                    onPress={generateSecret}
                  />
                </>
              )}
              <AppText variant="caption">
                1. GitHub → Settings → Secrets and variables → Actions → New repository secret, named
                exactly `WORKER_SECRET`.
              </AppText>
              <AppText variant="caption">
                2. Supabase: run Deploy Supabase backend. It copies the GitHub secret into the function
                secret, so you never paste it into the dashboard.
              </AppText>
              <AppText variant="caption">
                3. AgentMail webhook custom header `x-worker-secret`, same value, for the inbound
                inbox.
              </AppText>
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <View style={{ flex: 1 }}>
                  <NeonButton
                    label="Add GitHub secret"
                    icon="logo-github"
                    variant="ghost"
                    onPress={() => openUrl(githubSecretUrl)}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <NeonButton
                    label="Deploy backend"
                    icon="cloud-upload-outline"
                    variant="ghost"
                    onPress={() => openUrl(deployWorkflowUrl)}
                  />
                </View>
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label="Open autopilot workflow"
                  icon="logo-github"
                  variant="ghost"
                  onPress={() =>
                    openUrl(
                      'https://github.com/thatscorb98-create/NOVA-OS/actions/workflows/nova-autopilot.yml',
                    )
                  }
                />
              </View>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label={autopilotPaused ? 'Resume and run' : 'Run cycle now'}
                  icon="sync-outline"
                  variant="ghost"
                  onPress={() => void cloud.runCompanyCycle()}
                  loading={cloud.busy === 'worker' || cloud.busy === 'mode'}
                />
              </View>
            </View>
            <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
              FOR TRUE AUTONOMY: GENERATE `WORKER_SECRET` ABOVE, ADD IT TO GITHUB SECRETS, RUN THE DEPLOY
              WORKFLOW, THEN RUN THE AUTOPILOT WORKFLOW ONCE. THE SCHEDULE TAKES OVER FROM THERE.
            </AppText>
            <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
              A PAUSED COMPANY IS NOT A FAILURE: THE TICK SUCCEEDS, THE CYCLE RECORDS "PAUSED" AND DOES
              NOTHING. RUNNING A CYCLE HERE LIFTS THE PAUSE TO INTELLIGENCE FIRST.
            </AppText>
          </Panel>
        </FadeInView>

        <OutboundControls />

        <FadeInView delay={80}>
          <SectionHeader label="AgentMail" />
          <Panel accent={agentmailReady ? colors.success : colors.amber} style={{ gap: spacing.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusDot color={agentmailReady ? colors.success : colors.amber} size={7} />
              <AppText variant="heading">
                {agentmailReady ? 'AGENTMAIL KEY FOUND' : 'AGENTMAIL KEY MISSING'}
              </AppText>
            </View>
            <StatusLine
              label="API key"
              ok={agentmailReady}
              detail="AGENTMAIL_API_KEY in Supabase function secrets."
            />
            <StatusLine
              label="Sender identity"
              ok={Boolean(account?.from_email && account?.inbox_id)}
              detail={account?.from_email ?? 'No sender has been saved yet.'}
            />
            <StatusLine
              label="Sender confirmed"
              ok={Boolean(account?.verified)}
              detail="Confirm the inbox in AgentMail before marking it confirmed here."
            />

            <AppText variant="caption">
              1. Create an inbox at AgentMail and copy its address and inbox ID. 2. Create an API key.
              3. Add it in Supabase → Project Settings → Edge Functions → Secrets as
              `AGENTMAIL_API_KEY`. 4. Save the sender below. 5. Switch email on.
            </AppText>
            <NeonButton
              label="Open AgentMail"
              icon="open-outline"
              variant="ghost"
              onPress={() => openUrl('https://agentmail.to')}
            />

            <View
              style={{
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.panelBorder,
                backgroundColor: 'rgba(10, 14, 28, 0.9)',
                padding: spacing.md,
                gap: 4,
              }}
            >
              <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                INBOUND WEBHOOK
              </AppText>
              <AppText variant="caption" selectable>
                {inboxWebhookUrl || 'Connect Supabase to see the endpoint.'}
              </AppText>
            </View>
            <AppText variant="caption">
              In AgentMail create a webhook for this URL. Add the custom header `x-worker-secret`
              with the same value as WORKER_SECRET, and subscribe to message.received,
              message.delivered, message.bounced and message.complained. Without this, the Inbox
              stays empty: NOVA does not poll a mailbox.
            </AppText>

            <FormField
              label="From name"
              value={fromName}
              onChangeText={setFromName}
              placeholder="Local Reach Workshop"
              maxLength={120}
            />
            <FormField
              label="From email"
              value={fromEmail}
              onChangeText={setFromEmail}
              placeholder="hello@yourdomain.com"
              autoCapitalize="none"
              keyboardType="email-address"
              maxLength={200}
            />
            <FormField
              label="Reply-to (optional)"
              value={replyTo}
              onChangeText={setReplyTo}
              placeholder="hello@yourdomain.com"
              autoCapitalize="none"
              keyboardType="email-address"
              maxLength={200}
            />
            <FormField
              label="AgentMail inbox ID"
              value={inboxId}
              onChangeText={setInboxId}
              placeholder="inbox_…"
              autoCapitalize="none"
              maxLength={200}
              hint="The provider-side inbox id, not the email address."
            />

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  I confirmed this inbox in AgentMail
                </AppText>
                <AppText variant="micro" style={{ letterSpacing: 0 }}>
                  NOVA does not verify this claim; AgentMail still rejects a bad sender.
                </AppText>
              </View>
              <Switch
                value={verified}
                onValueChange={setVerified}
                trackColor={{ false: '#1A2036', true: `${colors.success}99` }}
                thumbColor={verified ? colors.success : '#8A93B8'}
              />
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  Enable this sender
                </AppText>
                <AppText variant="micro" style={{ letterSpacing: 0 }}>
                  The send path re-checks this and the email switch every time.
                </AppText>
              </View>
              <Switch
                value={senderEnabled}
                onValueChange={setSenderEnabled}
                trackColor={{ false: '#1A2036', true: `${colors.cyan}99` }}
                thumbColor={senderEnabled ? colors.cyan : '#8A93B8'}
              />
            </View>

            <NeonButton
              label={busy === 'sender' ? 'Saving…' : 'Save sender'}
              icon="save-outline"
              onPress={() => void saveSender()}
              loading={busy === 'sender'}
              disabled={Boolean(busy) || !fromEmail.trim()}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  Email switch
                </AppText>
                <AppText variant="micro" style={{ letterSpacing: 0 }}>
                  Off keeps every draft and approval in place but sends nothing.
                </AppText>
              </View>
              <Switch
                value={emailOn}
                onValueChange={(value) => void setEmailSwitch(value)}
                disabled={Boolean(busy)}
                trackColor={{ false: '#1A2036', true: `${colors.cyan}99` }}
                thumbColor={emailOn ? colors.cyan : '#8A93B8'}
              />
            </View>
          </Panel>
        </FadeInView>

        <FadeInView delay={120}>
          <SectionHeader label="Stripe" />
          <Panel accent={stripeReady ? colors.success : colors.amber} style={{ gap: spacing.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusDot color={stripeReady ? colors.success : colors.amber} size={7} />
              <AppText variant="heading">
                {stripeReady ? 'STRIPE KEY FOUND' : 'STRIPE KEY MISSING'}
              </AppText>
            </View>
            <StatusLine
              label="Secret key"
              ok={stripeReady}
              detail="STRIPE_SECRET_KEY in Supabase function secrets. Start with a test key."
            />
            <StatusLine
              label="Webhook signing secret"
              ok={stripeWebhookReady}
              detail="STRIPE_WEBHOOK_SECRET after adding the endpoint below."
            />
            <AppText variant="caption">
              1. Copy a test secret key from Stripe. 2. Add `STRIPE_SECRET_KEY` in Supabase secrets. 3.
              Add the webhook endpoint below in Stripe and subscribe to the checkout, payment and
              refund events. 4. Add its signing secret as `STRIPE_WEBHOOK_SECRET`. 5. Switch payments
              on here.
            </AppText>
            <View
              style={{
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.panelBorder,
                backgroundColor: 'rgba(10, 14, 28, 0.9)',
                padding: spacing.md,
              }}
            >
              <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                WEBHOOK ENDPOINT
              </AppText>
              <AppText variant="caption" selectable style={{ marginTop: 4 }}>
                {webhookUrl || 'Connect Supabase to see the endpoint.'}
              </AppText>
            </View>
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label="Stripe test keys"
                  icon="key-outline"
                  variant="ghost"
                  onPress={() => openUrl('https://dashboard.stripe.com/test/apikeys')}
                />
              </View>
              <View style={{ flex: 1 }}>
                <NeonButton
                  label="Stripe webhooks"
                  icon="git-branch-outline"
                  variant="ghost"
                  onPress={() => openUrl('https://dashboard.stripe.com/test/webhooks')}
                />
              </View>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  Payments
                </AppText>
                <AppText variant="micro" style={{ letterSpacing: 0 }}>
                  Checkout still requires an accepted quote and a verified webhook.
                </AppText>
              </View>
              <Switch
                value={paymentsOn}
                onValueChange={(value) => void setPaymentsSwitch(value)}
                disabled={Boolean(busy)}
                trackColor={{ false: '#1A2036', true: `${colors.success}99` }}
                thumbColor={paymentsOn ? colors.success : '#8A93B8'}
              />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  Live mode
                </AppText>
                <AppText variant="micro" style={{ letterSpacing: 0 }}>
                  Off uses Stripe test checkout. On can charge a real card.
                </AppText>
              </View>
              <Switch
                value={liveMode}
                onValueChange={(value) => void setLive(value)}
                disabled={Boolean(busy) || !paymentsOn}
                trackColor={{ false: '#1A2036', true: `${colors.danger}99` }}
                thumbColor={liveMode ? colors.danger : '#8A93B8'}
              />
            </View>
          </Panel>
        </FadeInView>

        <FadeInView delay={160}>
          <SectionHeader label="Discovery (optional)" />
          <Panel style={{ gap: spacing.sm }}>
            <StatusLine
              label="Search provider"
              ok={searchReady}
              detail="SEARCH_PROVIDER plus TAVILY_API_KEY or BRAVE_SEARCH_API_KEY in Supabase secrets."
            />
            <AppText variant="caption">
              Without a search key ATLAS can still be run, but it records zero results. It never
              invents a business.
            </AppText>
            <NeonButton
              label="Open secrets"
              icon="key-outline"
              variant="ghost"
              onPress={() => openUrl(secretsUrl)}
            />
          </Panel>
        </FadeInView>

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

        <Panel>
          <AppText variant="caption">
            Provider keys belong in Supabase function secrets, never in this app, a screenshot or a
            chat. The app only sees boolean status from the public health endpoint. The status check
            confirms a key exists, not that Stripe or AgentMail will accept a charge or a send.
          </AppText>
        </Panel>

        <Pressable onPress={() => openUrl(secretsUrl)} style={{ paddingVertical: spacing.sm }}>
          <AppText variant="micro" align="center" style={{ color: colors.cyan }}>
            OPEN SUPABASE FUNCTION SECRETS
          </AppText>
        </Pressable>
      </KeyboardAwareScrollView>
    </Screen>
  );
}
