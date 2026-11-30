import React from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Screen } from '@/components/ui/Screen';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { NeonButton } from '@/components/ui/NeonButton';
import { StatusDot } from '@/components/ui/Bits';
import { AgentCard } from '@/components/nova/AgentCard';
import { AGENTS } from '@/data/agents';
import { agentCloudWork } from '@/lib/agent-work';
import { formatRelative } from '@/lib/time';
import { useAgentRuntime } from '@/store/agent-runtime';
import { useCloud } from '@/store/cloud-store';
import { colors, spacing } from '@/theme';
import type { LeadStatus } from '@/lib/cloud/types';

function leadTone(status: LeadStatus): string {
  switch (status) {
    case 'qualified':
      return colors.success;
    case 'researched':
      return colors.cyan;
    case 'discovered':
      return colors.violetBright;
    case 'rejected':
      return colors.danger;
    default:
      return colors.textDim;
  }
}

export default function AgentsScreen() {
  const router = useRouter();
  const runtime = useAgentRuntime();
  const cloud = useCloud();

  const [nova, ...specialists] = AGENTS;
  const cloudOn = Boolean(cloud.session);
  const workerAlive = Boolean(cloud.health?.worker?.alive);
  const queued = cloud.health?.queue.queued ?? 0;

  const workFor = (agentId: string) =>
    agentCloudWork(cloud.jobs, agentId as (typeof AGENTS)[number]['id']);
  const agentBusy = (agentId: string) =>
    runtime.isBusy(`agent:${agentId}`) || workFor(agentId).running;
  const agentActivity = (agentId: string) => {
    const work = workFor(agentId);
    if (work.running && work.activity) return work.activity;
    return runtime.isBusy(`agent:${agentId}`) ? 'Thinking' : work.activity;
  };

  return (
    <Screen
      eyebrow="Agent network"
      title="Agents"
      subtitle="Seven specialists. One intelligence directing them."
    >
      <FadeInView>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <NeonButton
              label="Mail"
              icon="mail-outline"
              variant="ghost"
              onPress={() => router.push('/mail')}
            />
          </View>
          <View style={{ flex: 1 }}>
            <NeonButton
              label="Providers"
              icon="key-outline"
              variant="ghost"
              onPress={() => router.push('/providers')}
            />
          </View>
        </View>
      </FadeInView>

      <FadeInView delay={20} style={{ marginTop: spacing.sm }}>
        <NeonButton
          label="Agent activity · every action"
          icon="pulse-outline"
          onPress={() => router.push('/activity')}
        />
      </FadeInView>

      <FadeInView delay={40} style={{ marginTop: spacing.md }}>
        <Panel accent={workerAlive ? colors.success : colors.amber} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={workerAlive ? colors.success : colors.amber} size={6} />
            <AppText variant="bodyStrong" style={{ flex: 1, fontSize: 13 }}>
              {workerAlive ? 'ALWAYS-ON LOOP RUNNING' : cloudOn ? 'WORKER IDLE' : 'CLOUD OFFLINE'}
            </AppText>
            <AppText variant="micro" style={{ color: colors.textMuted }}>
              {cloudOn ? `${queued} QUEUED` : 'CONNECT'}
            </AppText>
          </View>
          <AppText variant="micro" style={{ letterSpacing: 0, lineHeight: 16 }}>
            {workerAlive
              ? 'Agents take work from the server queue. The phone can be closed; the autopilot checks every five minutes.'
              : cloudOn
                ? 'The queue is connected. Wake the worker in Providers and the agents continue without this phone.'
                : 'Sign in on the Cloud screen to start the always-on company loop.'}
          </AppText>
          <NeonButton
            label={cloudOn ? 'Open providers' : 'Connect cloud'}
            icon={cloudOn ? 'key-outline' : 'cloud-outline'}
            variant="ghost"
            onPress={() => router.push(cloudOn ? '/providers' : '/cloud')}
          />
        </Panel>
      </FadeInView>

      <FadeInView delay={60} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Core" />
        <AgentCard
          agent={nova}
          busy={agentBusy(nova.id)}
          activity={agentActivity(nova.id)}
          queued={workFor(nova.id).queued}
          idleLabel={cloudOn ? 'Always on' : 'Ready'}
          onPress={() => router.push(`/agent/${nova.id}`)}
        />
      </FadeInView>

      <FadeInView delay={80} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Specialists" />
        <View style={{ gap: spacing.sm }}>
          {specialists.map((agent) => (
            <AgentCard
              key={agent.id}
              agent={agent}
              busy={agentBusy(agent.id)}
              activity={agentActivity(agent.id)}
              queued={workFor(agent.id).queued}
              idleLabel={cloudOn ? 'Always on' : 'Ready'}
              onPress={() => router.push(`/agent/${agent.id}`)}
            />
          ))}
        </View>
      </FadeInView>

      <FadeInView delay={120} style={{ marginTop: spacing.xxl }}>
        <SectionHeader
          label={`Lead register · ${cloud.leads.length}`}
          actionLabel="Pipeline"
          onAction={() => router.push('/pipeline')}
        />
        <Panel padded={false}>
          {!cloud.session ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="lock-closed-outline"
                title="Sign in to see the register"
                body="Leads live in the owner's cloud row. Sign in on the Cloud screen."
                actionLabel="Open cloud"
                onAction={() => router.push('/cloud')}
              />
            </View>
          ) : cloud.leads.length === 0 ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="business-outline"
                title="No leads yet"
                body="Arm discovery and run a search. Only real businesses the provider returned appear here."
                actionLabel="Open company"
                onAction={() => router.push('/company')}
              />
            </View>
          ) : (
            <>
              {cloud.leads.slice(0, 8).map((lead, index) => (
                <Pressable
                  key={lead.id}
                  onPress={() => router.push('/company')}
                  style={({ pressed }) => ({
                    paddingHorizontal: spacing.lg,
                    paddingVertical: spacing.md,
                    borderTopWidth: index === 0 ? 0 : 1,
                    borderTopColor: colors.hairline,
                    gap: 3,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <View
                    style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}
                  >
                    <StatusDot color={leadTone(lead.status)} size={5} />
                    <AppText
                      variant="bodyStrong"
                      style={{ flex: 1, fontSize: 13.5 }}
                      numberOfLines={1}
                    >
                      {lead.business_name}
                    </AppText>
                    <AppText
                      variant="title"
                      style={{ fontSize: 16, color: leadTone(lead.status) }}
                    >
                      {lead.score === null ? '—' : String(lead.score)}
                    </AppText>
                  </View>
                  <AppText
                    variant="micro"
                    numberOfLines={1}
                    style={{ letterSpacing: 0.4, color: colors.textMuted }}
                  >
                    {`${lead.domain ?? lead.website ?? 'no website'} · ${lead.status.toUpperCase()} · ${formatRelative(
                      Date.parse(lead.discovered_at),
                    ).toUpperCase()}`}
                  </AppText>
                  <AppText
                    variant="micro"
                    numberOfLines={1}
                    style={{
                      letterSpacing: 0.3,
                      color: lead.recommended_service ? colors.violetBright : colors.amber,
                    }}
                  >
                    {lead.recommended_service
                      ? `RECOMMENDED · ${lead.recommended_service.toUpperCase()}`
                      : 'NO PRICED SERVICE ENABLED'}
                  </AppText>
                </Pressable>
              ))}
              <View style={{ padding: spacing.lg, paddingTop: spacing.md }}>
                <NeonButton
                  label={`Open all ${cloud.leads.length} leads`}
                  icon="arrow-forward-outline"
                  variant="ghost"
                  onPress={() => router.push('/company')}
                />
              </View>
            </>
          )}
        </Panel>
      </FadeInView>

      <FadeInView delay={160}>
        <AppText variant="micro" style={{ marginTop: spacing.xl, lineHeight: 16 }}>
          TAP AN AGENT TO CHAT WITH IT, READ ITS MEMORY OR DISABLE IT. “ALWAYS ON” MEANS THE SERVER
          LOOP IS CONNECTED; “WORKING” MEANS A REAL CLOUD JOB OR CHAT CALL IS RUNNING NOW.
        </AppText>
      </FadeInView>

      <FadeInView delay={200} style={{ marginTop: spacing.lg }}>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <NeonButton
              label="Open inbox"
              icon="mail-open-outline"
              variant="ghost"
              onPress={() => router.push('/mail')}
            />
          </View>
          <View style={{ flex: 1 }}>
            <NeonButton
              label="Inspect pipeline"
              icon="git-branch-outline"
              variant="ghost"
              onPress={() => router.push('/pipeline')}
            />
          </View>
        </View>
      </FadeInView>
    </Screen>
  );
}
