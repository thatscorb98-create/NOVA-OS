import React, { useCallback, useEffect, useState } from 'react';
import { Switch, TextInput, View } from 'react-native';

import { Screen } from '@/components/ui/Screen';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { AppText } from '@/components/ui/AppText';
import { StatusDot } from '@/components/ui/Bits';
import { NeonButton } from '@/components/ui/NeonButton';
import { FadeInView } from '@/components/ui/FadeInView';
import * as cloudApi from '@/lib/cloud/api';
import { getSupabase } from '@/lib/cloud/client';
import type { CloudAiCall, CloudAiGatewayState } from '@/lib/cloud/types';
import { colors, spacing } from '@/theme';

/**
 * Autonomy phase 3 — the model gateway's own panel.
 *
 * This screen is the switch, the budget and the receipt. It reads
 * `ai_gateway_state()` and writes through `set_ai_gateway()`, so the same
 * guards the worker hits (a zero budget cannot be switched on, the budget
 * cannot drop below money already spent) answer here as a readable error
 * instead of a raw database exception.
 *
 * It deliberately cannot spend: switching the gateway on spends nothing until
 * a job asks for a model call, and every call is charged against the budget
 * before it is made. Flipping the switch off stops the next call immediately.
 */

function timeOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${date.toLocaleTimeString(
        [],
        { hour: '2-digit', minute: '2-digit' },
      )}`;
}

function chargeLabel(cents: number | string | null): string {
  const value = Number(cents ?? 0);
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return 'free';
  return value < 1 ? `${value.toFixed(2)}¢` : `${Math.round(value)}¢`;
}

function CallRow({ call }: { call: CloudAiCall }) {
  const refused = call.status !== 'settled' && call.status !== 'reserved';
  const tone = call.status === 'settled'
    ? call.validator === 'fail'
      ? colors.amber
      : colors.success
    : refused
      ? colors.textMuted
      : colors.cyan;

  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: colors.hairline,
        paddingTop: spacing.sm,
        marginTop: spacing.sm,
        gap: 3,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <StatusDot color={tone} size={6} />
        <AppText variant="bodyStrong" style={{ fontSize: 12, flex: 1 }} numberOfLines={1}>
          {call.purpose}
        </AppText>
        <AppText variant="micro" color={tone}>
          {call.status.toUpperCase()}
          {call.validator ? ` · ${call.validator}` : ''}
        </AppText>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm }}>
        <AppText variant="micro" color={colors.textDim} numberOfLines={1} style={{ flex: 1 }}>
          {timeOf(call.created_at)} · {call.model}
        </AppText>
        <AppText variant="micro" color={colors.textMuted}>
          {chargeLabel(call.cents)} · {call.tokens_in}/{call.tokens_out} tok
        </AppText>
      </View>
      {call.error ? (
        <AppText variant="micro" color={colors.amber} numberOfLines={2}>
          {call.error}
        </AppText>
      ) : null}
    </View>
  );
}

export default function AiGatewayScreen() {
  const [state, setState] = useState<CloudAiGatewayState | null>(null);
  const [budget, setBudget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = getSupabase();
    if (!client) {
      setError('No cloud project is configured.');
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const next = await cloudApi.loadAiGateway(client);
      setState(next);
      setBudget((next.budgetCents / 100).toFixed(2));
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (enabled: boolean, budgetCents: number) => {
    const client = getSupabase();
    if (!client) {
      setError('No cloud project is configured.');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const next = await cloudApi.setAiGateway(client, enabled, budgetCents);
      setState(next);
      setBudget((next.budgetCents / 100).toFixed(2));
      setNotice(
        next.aiEnabled
          ? 'The gateway is on. Calls are charged against the budget before they are made.'
          : 'The gateway is off. The next model call is refused.',
      );
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    } finally {
      setBusy(false);
    }
  };

  const commitBudget = () => {
    const amount = Number(budget.replace(',', '.').trim());
    if (!Number.isFinite(amount) || amount < 0) {
      setError('Enter a budget as a number, for example 5.00.');
      return;
    }
    void save(state?.aiEnabled ?? false, Math.round(amount * 100));
  };

  const probe = async (drain: boolean) => {
    const client = getSupabase();
    if (!client) {
      setError('No cloud project is configured.');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      await cloudApi.queueAiProbe(client);
      if (drain) {
        const result = await cloudApi.runWorker(client, 3);
        setNotice(
          `Probe queued and the worker ran: ${result.succeeded} succeeded, ${result.claimed} claimed.`,
        );
      } else {
        setNotice('Probe queued. It runs on the worker’s next pass.');
      }
      const next = await cloudApi.loadAiGateway(client);
      setState(next);
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    } finally {
      setBusy(false);
    }
  };

  const spent = state?.spendCents ?? 0;
  const total = state?.budgetCents ?? 0;
  const share = total > 0 ? Math.min(1, spent / total) : 0;

  return (
    <Screen
      eyebrow="Autonomy · Phase 3"
      title="AI gateway"
      subtitle="The server-side model switch, its budget, and what each call cost."
    >
      {error ? (
        <FadeInView>
          <Panel accent={colors.danger}>
            <AppText variant="caption" color={colors.danger}>
              {error}
            </AppText>
          </Panel>
        </FadeInView>
      ) : null}

      {notice ? (
        <FadeInView style={{ marginTop: error ? spacing.md : 0 }}>
          <Panel accent={colors.cyan}>
            <AppText variant="caption" color={colors.cyanBright}>
              {notice}
            </AppText>
          </Panel>
        </FadeInView>
      ) : null}

      {!state ? (
        <FadeInView style={{ marginTop: spacing.lg }}>
          <Panel>
            <AppText variant="caption">
              {busy ? 'Reading the gateway state…' : 'No gateway state yet.'}
            </AppText>
          </Panel>
        </FadeInView>
      ) : null}

      {state ? (
        <>
          <FadeInView style={{ marginTop: spacing.lg }}>
            <SectionHeader label="Switch" />
            <Panel accent={state.aiEnabled ? colors.success : colors.amber}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <StatusDot color={state.aiEnabled ? colors.success : colors.amber} size={7} />
                <AppText variant="heading" style={{ flex: 1 }}>
                  {state.aiEnabled ? 'GATEWAY ON' : 'GATEWAY OFF'}
                </AppText>
                <Switch
                  value={state.aiEnabled}
                  onValueChange={(value) => {
                    void save(value, state.budgetCents);
                  }}
                  disabled={busy}
                  trackColor={{ false: colors.panelBorder, true: `${colors.success}88` }}
                  thumbColor={state.aiEnabled ? colors.success : colors.textMuted}
                />
              </View>
              <AppText variant="caption" style={{ marginTop: spacing.sm }}>
                While this is off, every model call is refused before it is made — nothing is sent
                to the provider and nothing is charged. A zero budget refuses calls even with the
                switch on.
              </AppText>
              <AppText variant="micro" color={colors.textDim} style={{ marginTop: spacing.sm }}>
                Calls also need the server-side model key. Without it the gateway records a
                refused call and stops; the panel shows that as a refused row, not a cost.
              </AppText>
            </Panel>
          </FadeInView>

          <FadeInView delay={30} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Budget" />
            <Panel>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <AppText variant="micro" style={{ letterSpacing: 1 }}>
                  SPENT
                </AppText>
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  {chargeLabel(spent)} of {chargeLabel(total)}
                </AppText>
              </View>
              <View
                style={{
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: colors.panelBorder,
                  marginTop: spacing.sm,
                  overflow: 'hidden',
                }}
              >
                <View
                  style={{
                    width: `${Math.round(share * 100)}%`,
                    height: '100%',
                    backgroundColor: share > 0.85 ? colors.amber : colors.violetBright,
                  }}
                />
              </View>
              <AppText variant="micro" color={colors.textDim} style={{ marginTop: spacing.sm }}>
                {chargeLabel(state.remainingCents)} remaining. Amounts are in cents; the provider’s
                rates are set on the server, so a call’s cost is an estimate charged up front and
                corrected when the reply arrives.
              </AppText>

              <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
                <TextInput
                  value={budget}
                  onChangeText={setBudget}
                  keyboardType="decimal-pad"
                  placeholder="5.00"
                  placeholderTextColor={colors.textDim}
                  style={{
                    flex: 1,
                    borderWidth: 1,
                    borderColor: colors.panelBorder,
                    borderRadius: 10,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    color: colors.text,
                  }}
                />
                <View style={{ width: 110 }}>
                  <NeonButton
                    label="Save budget"
                    variant="ghost"
                    onPress={commitBudget}
                    disabled={busy}
                  />
                </View>
              </View>
              <AppText variant="micro" color={colors.textDim} style={{ marginTop: spacing.sm }}>
                The budget cannot be set below what has already been spent, and the ceiling is
                1000.00.
              </AppText>
            </Panel>
          </FadeInView>

          <FadeInView delay={60} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Test the path" />
            <Panel accent={colors.violet}>
              <AppText variant="caption">
                A probe is the cheapest honest check: one call, one fixed instruction, one strict
                schema. It proves the switch, the budget and the validator against the deployed
                function without touching a lead.
              </AppText>
              <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
                <View style={{ flex: 1 }}>
                  <NeonButton
                    label="Queue probe"
                    icon="flask-outline"
                    variant="ghost"
                    onPress={() => {
                      void probe(false);
                    }}
                    disabled={busy}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <NeonButton
                    label="Queue + run"
                    icon="play-outline"
                    onPress={() => {
                      void probe(true);
                    }}
                    disabled={busy}
                  />
                </View>
              </View>
            </Panel>
          </FadeInView>

          <FadeInView delay={90} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Recent calls" actionLabel="Refresh" onAction={() => void load()} />
            <Panel>
              {state.recent.length === 0 ? (
                <AppText variant="caption">
                  No model call has been attempted yet. The ledger stays empty until the gateway is
                  on and a job asks for a call.
                </AppText>
              ) : (
                state.recent.map((call) => <CallRow key={call.id} call={call} />)
              )}
            </Panel>
          </FadeInView>

          <FadeInView delay={120} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="What this does not do" />
            <Panel style={{ gap: spacing.sm }}>
              <AppText variant="caption">
                The model never sees your API keys, never calls a tool and never writes to the
                database. It returns one JSON object the server checks against a schema; a reply
                that breaks the schema is recorded as a failed validation and is not used. Treat
                every recommendation as advice: prices come from your service catalogue, and money
                still only moves on a signature-verified payment.
              </AppText>
            </Panel>
          </FadeInView>
        </>
      ) : null}
    </Screen>
  );
}
