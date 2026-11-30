import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';

import { Screen } from '@/components/ui/Screen';
import { Panel } from '@/components/ui/Panel';
import { AppText } from '@/components/ui/AppText';
import { Chip, StatusDot } from '@/components/ui/Bits';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { NeonButton } from '@/components/ui/NeonButton';
import { getAgent } from '@/data/agents';
import { jobAgent, jobLabel } from '@/lib/agent-work';
import type {
  CloudCompanyCycle,
  CloudJob,
  CloudLead,
  CloudOutreachMessage,
} from '@/lib/cloud/types';
import { formatRelative } from '@/lib/time';
import { useCloud } from '@/store/cloud-store';
import { colors, spacing } from '@/theme';

/**
 * Agent activity.
 *
 * Every row is a real thing that happened: a job the server queue ran, or a
 * decision NOVA recorded for a company cycle. Tapping a row opens what that
 * action actually touched — the drafted or sent email, the lead it found, the
 * score it gave, the lead check it rejected, and the log lines it wrote.
 *
 * Nothing here is generated for display. If a payload points at a row the phone
 * has not loaded, the row says so instead of inventing content.
 */

type TimelineItem =
  | { id: string; at: number; kind: 'job'; job: CloudJob }
  | { id: string; at: number; kind: 'thought'; cycle: CloudCompanyCycle };

function statusTone(status: string): string {
  switch (status) {
    case 'succeeded':
      return colors.success;
    case 'running':
      return colors.cyan;
    case 'queued':
      return colors.violetBright;
    case 'failed':
    case 'dead':
    case 'blocked':
      return colors.danger;
    case 'action':
      return colors.emerald;
    default:
      return colors.textDim;
  }
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function prefix(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function jobSummary(job: CloudJob, message: CloudOutreachMessage | null): string {
  const result = job.result ?? {};
  const payload = job.payload ?? {};

  const verified = result.verified;
  if (typeof verified === 'boolean') {
    return verified ? 'VERIFIED AS A BUSINESS' : `REJECTED · ${text(result.reason, 'not a business page')}`;
  }

  const inserted = number(result.inserted);
  if (inserted !== null) {
    return `KEPT ${inserted} OF ${number(result.found) ?? 0} RESULT(S)`;
  }

  const score = number(result.score);
  if (score !== null) return `SCORED ${score}/100`;

  if (message) return message.subject;

  const reason = prefix(result.reason);
  if (reason) return reason.toUpperCase();

  const to = prefix(payload.toEmail) ?? prefix(payload.email);
  if (to) return `TO ${to}`;

  return '';
}

function LeadCard({ lead }: { lead: CloudLead }) {
  const signals = lead.signals ?? {};
  return (
    <View style={{ gap: 4, paddingVertical: spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <StatusDot
          color={
            lead.verified === false
              ? colors.danger
              : lead.verified === true
                ? colors.success
                : colors.amber
          }
          size={5}
        />
        <AppText variant="bodyStrong" style={{ flex: 1, fontSize: 13.5 }} numberOfLines={1}>
          {lead.business_name}
        </AppText>
        <AppText variant="title" style={{ fontSize: 16 }}>
          {lead.score === null ? '—' : String(lead.score)}
        </AppText>
      </View>

      <AppText variant="micro" style={{ letterSpacing: 0.4 }} numberOfLines={1}>
        {`${lead.domain ?? lead.website ?? 'no website'} · ${lead.status.toUpperCase()}`}
      </AppText>

      {lead.verification_reason ? (
        <AppText
          variant="micro"
          style={{
            letterSpacing: 0,
            lineHeight: 15,
            color: lead.verified === false ? colors.danger : colors.textMuted,
          }}
        >
          {`LEAD CHECK · ${lead.verification_reason}`}
        </AppText>
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
        {signals.outdated_site === true ? <Chip label="OUTDATED SITE" color={colors.amber} /> : null}
        {signals.no_ai_offer === true ? <Chip label="NO BOOKING" color={colors.violet} /> : null}
        {lead.verified === true ? <Chip label="VERIFIED" color={colors.success} /> : null}
        {lead.verified === false ? <Chip label="REJECTED" color={colors.danger} /> : null}
        {lead.recommended_service ? (
          <Chip label={lead.recommended_service.toUpperCase()} color={colors.violetBright} />
        ) : null}
      </View>

      {Array.isArray((lead.score_breakdown as { reasons?: unknown })?.reasons) ? (
        <View style={{ gap: 2, marginTop: 2 }}>
          {((lead.score_breakdown as { reasons: string[] }).reasons ?? []).slice(0, 4).map((reason) => (
            <AppText key={reason} variant="micro" style={{ letterSpacing: 0, lineHeight: 15 }}>
              {`· ${reason}`}
            </AppText>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function MessageCard({ message }: { message: CloudOutreachMessage }) {
  return (
    <View style={{ gap: 4, paddingVertical: spacing.sm }}>
      <AppText variant="micro" style={{ letterSpacing: 0.5, color: colors.violetBright }}>
        {`${message.status.toUpperCase()}${message.sent_at ? ` · ${formatRelative(Date.parse(message.sent_at)).toUpperCase()}` : ''}`}
      </AppText>
      <AppText variant="micro" style={{ letterSpacing: 0.3 }}>
        {`TO ${message.to_name ? `${message.to_name} <${message.to_email}>` : message.to_email}`}
      </AppText>
      <AppText variant="bodyStrong" style={{ fontSize: 13.5 }}>
        {message.subject}
      </AppText>
      <View
        style={{
          padding: spacing.md,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.hairline,
          backgroundColor: 'rgba(8, 12, 24, 0.6)',
        }}
      >
        <AppText variant="micro" style={{ letterSpacing: 0, lineHeight: 17 }}>
          {message.body}
        </AppText>
      </View>
      {message.failed_reason ? (
        <AppText variant="micro" style={{ color: colors.danger, letterSpacing: 0 }}>
          {message.failed_reason}
        </AppText>
      ) : null}
    </View>
  );
}

export default function ActivityScreen() {
  const cloud = useCloud();
  const router = useRouter();
  const [openId, setOpenId] = useState<string | null>(null);

  const items = useMemo<TimelineItem[]>(() => {
    const jobs: TimelineItem[] = cloud.jobs.map((job) => ({
      id: `job:${job.id}`,
      at: Date.parse(job.created_at) || 0,
      kind: 'job',
      job,
    }));

    const thoughts: TimelineItem[] = cloud.companyCycles.map((cycle) => ({
      id: `cycle:${cycle.id}`,
      at: Date.parse(cycle.created_at) || 0,
      kind: 'thought',
      cycle,
    }));

    return [...jobs, ...thoughts].sort((a, b) => b.at - a.at).slice(0, 80);
  }, [cloud.jobs, cloud.companyCycles]);

  const leadFor = (job: CloudJob): CloudLead | null => {
    const leadId = prefix(job.payload?.leadId);
    if (!leadId) return null;
    return cloud.leads.find((lead) => lead.id === leadId) ?? null;
  };

  const messageFor = (job: CloudJob): CloudOutreachMessage | null => {
    const messageId = prefix(job.payload?.messageId);
    if (messageId) {
      const direct = cloud.outreach.find((message) => message.id === messageId);
      if (direct) return direct;
    }
    const leadId = prefix(job.payload?.leadId);
    if (leadId) {
      return cloud.outreach.find((message) => message.lead_id === leadId) ?? null;
    }
    return null;
  };

  const stepsFor = (job: CloudJob) =>
    cloud.events
      .filter((event) => event.job_id === job.id)
      .slice(0, 10)
      .reverse();

  const foundFor = (job: CloudJob) =>
    cloud.leads.filter((lead) => lead.discovered_by_job_id === job.id);

  return (
    <Screen
      eyebrow="Nova OS"
      title="Activity"
      subtitle="Every thought and action the agents took, newest first."
    >
      <FadeInView>
        <Panel accent={colors.cyan} style={{ gap: spacing.sm }}>
          <AppText variant="caption">
            One row per real event: a job the server queue ran, or a decision NOVA recorded before
            queueing work. Tap a row to open what it touched — the draft, the sent email, the lead,
            the score or the rejected lead check.
          </AppText>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <NeonButton
                label="Refresh"
                icon="refresh-outline"
                variant="ghost"
                onPress={() => void cloud.refresh()}
                loading={cloud.busy === 'refresh'}
              />
            </View>
            <View style={{ flex: 1 }}>
              <NeonButton
                label="Run a cycle"
                icon="flash-outline"
                variant="ghost"
                onPress={() => void cloud.runCompanyCycle()}
                loading={cloud.busy === 'worker'}
              />
            </View>
          </View>
        </Panel>
      </FadeInView>

      <FadeInView delay={40} style={{ marginTop: spacing.lg }}>
        <Panel padded={false}>
          {!cloud.session ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="lock-closed-outline"
                title="Sign in to see agent activity"
                body="The queue, the decisions and the payloads live in the owner's cloud."
                actionLabel="Open cloud"
                onAction={() => router.push('/cloud')}
              />
            </View>
          ) : items.length === 0 ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="pulse-outline"
                title="Nothing has run yet"
                body="Arm the engine or run a cycle. Every action the agents take appears here with what it produced."
                actionLabel="Open company"
                onAction={() => router.push('/company')}
              />
            </View>
          ) : (
            items.map((item, index) => {
              const isJob = item.kind === 'job';
              const job = isJob ? item.job : null;
              const cycle = isJob ? null : item.cycle;
              const agentId = job ? jobAgent(job.kind) ?? 'nova' : 'nova';
              const agent = getAgent(agentId);
              const status = job ? job.status : cycle?.status ?? 'idle';
              const message = job ? messageFor(job) : null;
              const lead = job ? leadFor(job) : null;
              const found = job ? foundFor(job) : [];
              const steps = job ? stepsFor(job) : [];
              const isOpen = openId === item.id;
              const summary = job
                ? jobSummary(job, message)
                : `THOUGHT · ${(cycle?.decision ?? 'none').replace(/_/g, ' ').toUpperCase()}`;

              return (
                <Pressable
                  key={item.id}
                  onPress={() => setOpenId(isOpen ? null : item.id)}
                  style={({ pressed }) => ({
                    paddingHorizontal: spacing.lg,
                    paddingVertical: spacing.md,
                    borderTopWidth: index === 0 ? 0 : 1,
                    borderTopColor: colors.hairline,
                    gap: 4,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                    <StatusDot color={statusTone(status)} size={5} />
                    <AppText variant="micro" style={{ letterSpacing: 0.6, color: agent.accent }}>
                      {agent.name.toUpperCase()}
                    </AppText>
                    <AppText
                      variant="bodyStrong"
                      style={{ flex: 1, fontSize: 13 }}
                      numberOfLines={1}
                    >
                      {job ? jobLabel(job.kind) : 'Choosing the next company action'}
                    </AppText>
                    <Ionicons
                      name={isOpen ? 'chevron-up' : 'chevron-down'}
                      size={13}
                      color={colors.textDim}
                    />
                  </View>

                  <AppText variant="micro" numberOfLines={2} style={{ letterSpacing: 0.3 }}>
                    {`${status.toUpperCase()} · ${formatRelative(item.at).toUpperCase()}${
                      summary ? ` · ${summary}` : ''
                    }`}
                  </AppText>

                  {isOpen ? (
                    <View
                      style={{
                        marginTop: spacing.sm,
                        paddingTop: spacing.sm,
                        borderTopWidth: 1,
                        borderTopColor: colors.hairline,
                        gap: spacing.sm,
                      }}
                    >
                      {cycle ? (
                        <View style={{ gap: 3 }}>
                          <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                            {`DECISION · ${cycle.decision.replace(/_/g, ' ').toUpperCase()} · ${cycle.status.toUpperCase()}`}
                          </AppText>
                          {typeof cycle.detail?.reason === 'string' ? (
                            <AppText variant="micro" style={{ letterSpacing: 0, lineHeight: 16 }}>
                              {cycle.detail.reason}
                            </AppText>
                          ) : null}
                          {Array.isArray(cycle.detail?.holds) && cycle.detail.holds.length > 0 ? (
                            (cycle.detail.holds as string[]).slice(0, 4).map((hold) => (
                              <AppText
                                key={hold}
                                variant="micro"
                                style={{ letterSpacing: 0, lineHeight: 16, color: colors.amber }}
                              >
                                {`HELD · ${hold}`}
                              </AppText>
                            ))
                          ) : null}
                          {prefix(cycle.detail?.kind) ? (
                            <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                              {`QUEUED · ${text(cycle.detail?.kind).toUpperCase()}`}
                            </AppText>
                          ) : null}
                        </View>
                      ) : null}

                      {lead ? <LeadCard lead={lead} /> : null}
                      {message ? <MessageCard message={message} /> : null}

                      {found.length > 0 ? (
                        <View style={{ gap: 2 }}>
                          <AppText variant="micro" style={{ letterSpacing: 0.5, color: colors.cyan }}>
                            {`FOUND BY THIS SEARCH · ${found.length}`}
                          </AppText>
                          {found.slice(0, 6).map((item) => (
                            <AppText
                              key={item.id}
                              variant="micro"
                              numberOfLines={1}
                              style={{ letterSpacing: 0 }}
                            >
                              {`${item.business_name} · ${item.domain ?? 'no domain'} · ${
                                item.verified === false
                                  ? 'REJECTED'
                                  : item.verified === true
                                    ? 'VERIFIED'
                                    : 'UNCHECKED'
                              }`}
                            </AppText>
                          ))}
                        </View>
                      ) : null}

                      {job?.last_error ? (
                        <AppText
                          variant="micro"
                          style={{ letterSpacing: 0, lineHeight: 16, color: colors.danger }}
                        >
                          {`ERROR · ${job.last_error}`}
                        </AppText>
                      ) : null}

                      {steps.length > 0 ? (
                        <View style={{ gap: 3 }}>
                          <AppText variant="micro" style={{ letterSpacing: 0.5 }}>
                            STEPS
                          </AppText>
                          {steps.map((event) => (
                            <AppText
                              key={event.id}
                              variant="micro"
                              style={{
                                letterSpacing: 0,
                                lineHeight: 16,
                                color:
                                  event.level === 'error'
                                    ? colors.danger
                                    : event.level === 'warn'
                                      ? colors.amber
                                      : colors.textMuted,
                              }}
                            >
                              {`· ${event.message}`}
                            </AppText>
                          ))}
                        </View>
                      ) : null}

                      {!lead && !message && found.length === 0 && steps.length === 0 && !cycle ? (
                        <AppText variant="micro" style={{ letterSpacing: 0, lineHeight: 16 }}>
                          This action did not touch a lead or an email. Its result was{' '}
                          {job?.result ? JSON.stringify(job.result).slice(0, 300) : 'empty'}.
                        </AppText>
                      ) : null}

                      {job ? (
                        <AppText variant="micro" style={{ letterSpacing: 0.3, color: colors.textDim }}>
                          {`JOB ${job.id.slice(0, 8)} · ATTEMPT ${job.attempts}/${job.max_attempts}`}
                        </AppText>
                      ) : null}
                    </View>
                  ) : null}
                </Pressable>
              );
            })
          )}
        </Panel>
      </FadeInView>

      <FadeInView delay={80} style={{ marginTop: spacing.lg }}>
        <AppText variant="micro" style={{ lineHeight: 16 }}>
          ROWS ARE THE QUEUE AND THE COMPANY CYCLES, NOT A SIMULATION. A JOB SHOWS THE LEAD, MESSAGE
          OR SCORE IT TOUCHED; A THOUGHT SHOWS WHY NOVA QUEUED THE NEXT STEP OR HELD IT.
        </AppText>
      </FadeInView>
    </Screen>
  );
}
