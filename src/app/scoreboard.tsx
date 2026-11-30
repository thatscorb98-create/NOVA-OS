import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { Screen } from '@/components/ui/Screen';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { AppText } from '@/components/ui/AppText';
import { NeonButton } from '@/components/ui/NeonButton';
import { FadeInView } from '@/components/ui/FadeInView';
import { StatusDot } from '@/components/ui/Bits';
import * as cloudApi from '@/lib/cloud/api';
import { getSupabase } from '@/lib/cloud/client';
import {
  bounceIsBreaching,
  complaintIsBreaching,
  funnelRates,
  money,
  percent,
  SCOREBOARD_MIN_SAMPLE,
} from '@/lib/cloud/scoreboard-math';
import type { CloudCopyVariants, CloudScoreboard } from '@/lib/cloud/types';
import { colors, spacing } from '@/theme';

/**
 * Autonomy phase 2: the Scoreboard.
 *
 * Every number here comes from `scoreboard()`, which excludes `is_test` rows and
 * returns null instead of a rate whose denominator is zero. A rate is only
 * shown in full when its sample is big enough; under that it is greyed and
 * labelled with its n, so nobody reads a 100% reply rate off two sends.
 */

const FUNNEL_LABELS = [
  'Sent',
  'Delivered',
  'Replied',
  'Positive reply',
  'Quote sent',
  'Quote accepted',
  'Paid',
  'Delivered',
];

function Stat({
  label,
  value,
  note,
  color,
}: {
  label: string;
  value: string;
  note?: string;
  color?: string;
}) {
  return (
    <View style={{ flex: 1, minWidth: 130, gap: 2 }}>
      <AppText variant="micro" style={{ letterSpacing: 1 }}>
        {label.toUpperCase()}
      </AppText>
      <AppText variant="heading" style={{ fontSize: 20, color: color ?? colors.text }}>
        {value}
      </AppText>
      {note ? (
        <AppText variant="micro" color={colors.textDim}>
          {note}
        </AppText>
      ) : null}
    </View>
  );
}

export default function ScoreboardScreen() {
  const [board, setBoard] = useState<CloudScoreboard | null>(null);
  const [copy, setCopy] = useState<CloudCopyVariants | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = getSupabase();
    if (!client) {
      setError('No cloud project is configured.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const [nextBoard, nextCopy] = await Promise.all([
        cloudApi.loadScoreboard(client),
        cloudApi.loadCopyVariants(client),
      ]);
      setBoard(nextBoard);
      setCopy(nextCopy);
    } catch (thrown) {
      setError(cloudApi.describeCloudError(thrown));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const funnel = funnelRates(board?.funnel ?? []);
  const minSample = SCOREBOARD_MIN_SAMPLE;

  return (
    <Screen
      eyebrow="Measurement"
      title="Scoreboard"
      subtitle="What the company actually did, what it cost, and how healthy the loop is."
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

      {!board ? (
        <FadeInView style={{ marginTop: spacing.lg }}>
          <Panel>
            <AppText variant="caption">
              {busy ? 'Reading the numbers…' : 'No numbers yet.'}
            </AppText>
          </Panel>
        </FadeInView>
      ) : null}

      {board ? (
        <>
          <FadeInView>
            <SectionHeader label="Headline" />
            <Panel accent={board.headline.net_cents >= 0 ? colors.success : colors.danger}>
              <View style={{ flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
                <Stat
                  label="Net"
                  value={money(board.headline.net_cents)}
                  note="verified revenue − recorded costs"
                  color={board.headline.net_cents >= 0 ? colors.success : colors.danger}
                />
                <Stat label="Revenue" value={money(board.headline.verified_revenue_cents)} note="paid orders, test rows excluded" />
                <Stat label="Costs" value={money(board.headline.costs_cents)} note="expenses + AI" />
              </View>
              <View style={{ marginTop: spacing.md, flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
                <Stat
                  label="Owner minutes"
                  value={String(board.headline.owner_minutes)}
                  note="sum recorded on paid orders"
                />
                <Stat
                  label="Per owner minute"
                  value={money(board.headline.cents_per_owner_minute)}
                  note="revenue ÷ owner minutes"
                />
                <Stat label="Refunds" value={money(board.cost.refund_cents)} note="reported, not netted" />
              </View>
            </Panel>
          </FadeInView>

          <FadeInView delay={30} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Funnel" />
            <Panel>
              {funnel.length === 0 ? (
                <AppText variant="caption">Nothing has been sent yet.</AppText>
              ) : (
                funnel.map((stage, index) => {
                  const label = FUNNEL_LABELS[index] ?? stage.stage;
                  const previous = stage.previous;
                  const rate = stage.rate;
                  return (
                    <View
                      key={`${stage.stage}-${index}`}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: spacing.sm,
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderTopColor: colors.hairline,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                          {label}
                        </AppText>
                        <AppText variant="micro" color={colors.textDim}>
                          n = {stage.n}
                          {index > 0 ? ` of ${previous ?? 0}` : ''}
                        </AppText>
                      </View>
                      <AppText
                        variant="bodyStrong"
                        style={{ fontSize: 14 }}
                        color={rate === null ? colors.textDim : colors.text}
                      >
                        {rate === null ? `needs n ≥ ${minSample}` : `${rate.toFixed(1)}%`}
                      </AppText>
                    </View>
                  );
                })
              )}
              <AppText variant="micro" color={colors.textDim} style={{ marginTop: spacing.sm }}>
                A greyed rate means the step before it has fewer than {minSample} rows. Test rows are
                excluded from every count.
              </AppText>
            </Panel>
          </FadeInView>

          <FadeInView delay={45} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Copy test" />
            <Panel>
              {(copy?.arms ?? []).map((arm, index) => {
                const enough = arm.sent >= (copy?.min_sample ?? 500);
                const rate = arm.sent > 0 ? (arm.positive / arm.sent) * 100 : null;
                return (
                  <View
                    key={arm.variant}
                    style={{
                      paddingVertical: spacing.sm,
                      borderTopWidth: index === 0 ? 0 : 1,
                      borderTopColor: colors.hairline,
                    }}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                        {arm.variant === 'llm' ? 'Model copy' : 'Template copy'}
                      </AppText>
                      <AppText variant="micro" color={enough ? colors.text : colors.textDim}>
                        {rate === null ? 'no sends' : `${rate.toFixed(1)}% positive`}
                      </AppText>
                    </View>
                    <AppText variant="micro" color={colors.textDim}>
                      {arm.sent} sent · {arm.delivered} delivered · {arm.replied} replied ·{' '}
                      {arm.positive} positive
                    </AppText>
                  </View>
                );
              })}
              <AppText variant="micro" color={colors.textDim} style={{ marginTop: spacing.sm }}>
                Leads are split by a hash of the lead id, so both arms see comparable leads and a
                follow-up stays in its arm. No winner is declared under {copy?.min_sample ?? 500}
                {' '}sends per arm; until then this compares positive replies only.
              </AppText>
            </Panel>
          </FadeInView>

          <FadeInView delay={60} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Deliverability (30 days)" />
            <Panel accent={complaintIsBreaching(board.deliverability.complained) ? colors.danger : colors.hairline}>
              <View style={{ flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
                <Stat
                  label="Bounce"
                  value={percent(board.deliverability.bounce_pct)}
                  note={`${board.deliverability.bounced} of ${funnel.find((s) => s.stage === 'sent')?.n ?? 0} sent`}
                  color={bounceIsBreaching(board.deliverability.bounce_pct) ? colors.danger : colors.text}
                />
                <Stat
                  label="Complaint"
                  value={percent(board.deliverability.complaint_pct)}
                  note={`${board.deliverability.complained} complaint(s)`}
                  color={complaintIsBreaching(board.deliverability.complained) ? colors.danger : colors.text}
                />
                <Stat label="Suppressed" value={String(board.deliverability.suppressed)} note="opt-outs and complaints" />
              </View>
            </Panel>
          </FadeInView>

          <FadeInView delay={90} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Cost" />
            <Panel>
              <View style={{ flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
                <Stat label="Cost per lead" value={money(board.cost.cost_per_lead_cents)} note={`${board.cost.leads} live leads`} />
                <Stat label="Cost per order" value={money(board.cost.cost_per_order_cents)} note={`${board.cost.orders} paid order(s)`} />
                <Stat
                  label="Revenue / owner hour"
                  value={money(board.cost.revenue_per_owner_hour_cents)}
                  note="60-minute hour, paid orders"
                />
              </View>
              <View style={{ marginTop: spacing.md, flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
                <Stat label="Search calls" value={String(board.cost.provider_calls)} note="provider calls recorded" />
                <Stat label="AI spend" value={money(board.cost.ai_cents)} note="ai_ledger, settled + reserved" />
                <Stat label="Expenses" value={money(board.cost.expenses_cents)} note="owner-recorded" />
              </View>
            </Panel>
          </FadeInView>

          <FadeInView delay={120} style={{ marginTop: spacing.xxl }}>
            <SectionHeader label="Health" />
            <Panel>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <StatusDot color={board.health.worker.alive ? colors.success : colors.amber} size={7} />
                <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                  {board.health.worker.alive ? 'Worker alive' : 'Worker not seen recently'}
                </AppText>
              </View>
              <AppText variant="micro" color={colors.textDim} style={{ marginTop: 2 }}>
                {board.health.worker.last_seen_at
                  ? `Last heartbeat ${board.health.worker.gap_seconds ?? 0}s ago`
                  : 'No heartbeat recorded yet'}
              </AppText>

              <AppText variant="micro" style={{ letterSpacing: 1, marginTop: spacing.md }}>
                CYCLES (7 DAYS)
              </AppText>
              <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', marginTop: spacing.xs }}>
                {Object.keys(board.health.cycles_7d).length === 0 ? (
                  <AppText variant="caption" color={colors.textDim}>
                    No cycles yet.
                  </AppText>
                ) : (
                  Object.entries(board.health.cycles_7d).map(([status, count]) => (
                    <AppText key={status} variant="caption" color={colors.textMuted}>
                      {status}: {count}
                    </AppText>
                  ))
                )}
              </View>

              <AppText variant="micro" style={{ letterSpacing: 1, marginTop: spacing.md }}>
                JOB FAILURES (30 DAYS)
              </AppText>
              {board.health.jobs_30d.length === 0 ? (
                <AppText variant="caption" color={colors.textDim}>
                  No jobs recorded.
                </AppText>
              ) : (
                board.health.jobs_30d.map((row) => (
                  <View
                    key={row.kind}
                    style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}
                  >
                    <AppText variant="caption" style={{ flex: 1 }}>
                      {row.kind}
                    </AppText>
                    <AppText variant="caption" color={colors.textDim}>
                      {row.failed}/{row.total} · {percent(row.failed_pct)}
                    </AppText>
                  </View>
                ))
              )}
            </Panel>
          </FadeInView>
        </>
      ) : null}

      <FadeInView delay={150} style={{ marginTop: spacing.xxl }}>
        <NeonButton
          label={busy ? 'Refreshing…' : 'Refresh'}
          icon="refresh-outline"
          variant="ghost"
          onPress={() => void load()}
        />
      </FadeInView>
    </Screen>
  );
}
