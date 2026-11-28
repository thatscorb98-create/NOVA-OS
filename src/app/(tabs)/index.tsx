import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';

import { Screen } from '@/components/ui/Screen';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { AppText } from '@/components/ui/AppText';
import { StatTile, StatusDot, StatusPill } from '@/components/ui/Bits';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { NeonButton } from '@/components/ui/NeonButton';
import { AgentCard } from '@/components/nova/AgentCard';
import { NovaOrb } from '@/components/nova/NovaOrb';
import { AGENTS, getAgent } from '@/data/agents';
import { agentCloudWork, jobAgent, jobLabel } from '@/lib/agent-work';
import { formatRelative } from '@/lib/time';
import { useAgentRuntime } from '@/store/agent-runtime';
import { useCloud } from '@/store/cloud-store';
import { useNova } from '@/store/nova-store';
import { colors, spacing } from '@/theme';
import type { ActivityEvent, IconName } from '@/types/nova';

const ACTIVITY_ICONS: Record<ActivityEvent['kind'], IconName> = {
  mission: 'pulse-outline',
  project: 'layers-outline',
  chat: 'chatbubble-ellipses-outline',
  system: 'pulse-outline',
  agent: 'people-outline',
};

function jobTone(status: string): string {
  switch (status) {
    case 'running':
      return colors.cyan;
    case 'queued':
      return colors.violetBright;
    case 'succeeded':
      return colors.success;
    case 'failed':
    case 'dead':
      return colors.danger;
    default:
      return colors.textDim;
  }
}

export default function HomeScreen() {
  const router = useRouter();
  const { activity, memories } = useNova();
  const runtime = useAgentRuntime();
  const cloud = useCloud();

  const cloudOn = Boolean(cloud.session);
  const localActivity = activity.filter((event) => event.kind !== 'mission');
  const workerAlive = Boolean(cloud.health?.worker?.alive);
  const mode = cloud.health?.settings?.autonomy_mode?.toUpperCase() ?? 'OFFLINE';
  const runningJobs = cloud.jobs.filter((job) => job.status === 'running').length;
  const queuedJobs = cloud.health?.queue.queued ?? 0;

  const workFor = (agentId: string) =>
    agentCloudWork(cloud.jobs, agentId as (typeof AGENTS)[number]['id']);
  const agentBusy = (agentId: string) =>
    runtime.isBusy(`agent:${agentId}`) || workFor(agentId).running;
  const agentActivity = (agentId: string) => {
    const work = workFor(agentId);
    if (work.running && work.activity) return work.activity;
    return runtime.isBusy(`agent:${agentId}`) ? 'Thinking' : work.activity;
  };

  const summary = !cloudOn
    ? 'Connect the cloud and NOVA will keep working while this phone is closed.'
    : workerAlive
      ? 'The company loop is live. Agents pull work from the queue without a mission.'
      : 'The cloud is connected. Wake the worker and the queue takes over.';

  const runCycle = () => {
    if (!cloudOn) {
      router.push('/cloud');
      return;
    }
    void cloud.runCompanyCycle();
  };

  React.useEffect(() => {
    if (!cloud.session) return;
    const timer = setInterval(() => {
      void cloud.refresh();
    }, 60_000);
    return () => clearInterval(timer);
  }, [cloud.session, cloud.refresh]);

  return (
    <Screen
      eyebrow="Nova OS"
      title="Command Center"
      subtitle="Always-on operations."
      right={
        <StatusPill
          label={workerAlive ? 'Autopilot live' : cloudOn ? 'Worker idle' : 'Cloud offline'}
          color={workerAlive ? colors.success : cloudOn ? colors.amber : colors.textDim}
        />
      }
    >
      <FadeInView>
        <Panel glow style={{ alignItems: 'center', paddingVertical: spacing.xxl }}>
          <NovaOrb size={148} offline={!cloudOn && !runtime.hasKey} />

          <AppText variant="title" style={{ marginTop: spacing.md, letterSpacing: 7 }}>
            NOVA
          </AppText>
          <AppText variant="micro" style={{ marginTop: spacing.xs, letterSpacing: 1.6 }}>
            CENTRAL INTELLIGENCE
          </AppText>
          <AppText
            variant="caption"
            align="center"
            style={{ marginTop: spacing.md, maxWidth: 290 }}
          >
            {summary}
          </AppText>

          <Pressable onPress={() => router.push('/providers')} hitSlop={6}>
            {({ pressed }) => (
              <AppText
                variant="micro"
                align="center"
                style={{
                  marginTop: spacing.md,
                  letterSpacing: 0.7,
                  color: workerAlive
                    ? colors.success
                    : cloudOn
                      ? colors.amber
                      : pressed
                        ? colors.cyanBright
                        : colors.textDim,
                }}
              >
                {workerAlive
                  ? `AUTOPILOT RUNNING · ${mode}`
                  : cloudOn
                    ? 'AUTOPILOT IDLE · OPEN PROVIDERS TO WAKE THE WORKER'
                    : 'CLOUD OFFLINE · TAP TO CONNECT'}
              </AppText>
            )}
          </Pressable>

          <Pressable
            onPress={() => router.push('/memory')}
            hitSlop={6}
            style={{
              marginTop: spacing.md,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <Ionicons name="library-outline" size={11} color={colors.violetBright} />
            <AppText variant="micro" style={{ color: colors.violetBright }}>
              MEMORY · {memories.length} SAVED
            </AppText>
          </Pressable>

          <View
            style={{
              flexDirection: 'row',
              gap: spacing.sm,
              marginTop: spacing.lg,
              alignSelf: 'stretch',
            }}
          >
            <View style={{ flex: 1 }}>
              <NeonButton label="Open Chat" icon="sparkles" onPress={() => router.push('/chat')} />
            </View>
            <View style={{ flex: 1 }}>
              <NeonButton
                label={cloudOn ? 'Run now' : 'Connect cloud'}
                icon={cloudOn ? 'play-outline' : 'cloud-outline'}
                variant="ghost"
                onPress={runCycle}
                loading={cloud.busy === 'worker'}
              />
            </View>
          </View>
        </Panel>
      </FadeInView>

      <FadeInView delay={80}>
        <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg }}>
          <StatTile
            value={cloudOn ? String(runningJobs) : '—'}
            label="Active jobs"
            accent={colors.cyan}
          />
          <StatTile value={cloudOn ? String(queuedJobs) : '—'} label="Queued" accent={colors.violetBright} />
          <StatTile value={cloudOn ? String(cloud.leads.length) : '—'} label="Leads" accent={colors.emerald} />
        </View>
      </FadeInView>

      <FadeInView delay={110} style={{ marginTop: spacing.md }}>
        <Panel onPress={() => router.push('/providers')} style={{ paddingVertical: spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={workerAlive ? colors.success : colors.amber} size={5} />
            <AppText variant="micro" style={{ flex: 1, letterSpacing: 0.5 }}>
              {workerAlive
                ? `${runningJobs} RUNNING · ${queuedJobs} QUEUED · AUTOPILOT CHECKS EVERY 5 MIN`
                : cloudOn
                  ? 'WORKER OFFLINE · THE QUEUE WAITS FOR THE NEXT TICK'
                  : 'SIGN IN TO START THE ALWAYS-ON COMPANY LOOP'}
            </AppText>
            <Ionicons name="chevron-forward" size={13} color={colors.textDim} />
          </View>
        </Panel>
      </FadeInView>

      <FadeInView delay={140} style={{ marginTop: spacing.lg }}>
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

      <FadeInView delay={180} style={{ marginTop: spacing.xxl }}>
        <SectionHeader
          label="Live operations"
          actionLabel={cloudOn ? 'Refresh' : 'Connect'}
          onAction={() => {
            if (cloudOn) void cloud.refresh();
            else router.push('/cloud');
          }}
        />
        <Panel padded={false}>
          {!cloudOn ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="cloud-offline-outline"
                title="The loop is offline"
                body="Sign in to the cloud. NOVA will queue company work and keep running after this phone is closed."
                actionLabel="Connect cloud"
                onAction={() => router.push('/cloud')}
              />
            </View>
          ) : cloud.jobs.length === 0 ? (
            <View style={{ padding: spacing.lg }}>
              <EmptyState
                compact
                icon="pulse-outline"
                title="Queue idle"
                body="The autopilot wakes every five minutes and chooses the next useful company action."
                actionLabel="Run a cycle now"
                onAction={runCycle}
              />
            </View>
          ) : (
            cloud.jobs.slice(0, 6).map((job, index) => {
              const owner = jobAgent(job.kind);
              const agent = owner ? getAgent(owner) : null;
              return (
                <View
                  key={job.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.md,
                    paddingHorizontal: spacing.lg,
                    paddingVertical: spacing.md,
                    borderTopWidth: index === 0 ? 0 : 1,
                    borderTopColor: colors.hairline,
                  }}
                >
                  <StatusDot color={jobTone(job.status)} size={5} />
                  <View style={{ flex: 1 }}>
                    <AppText variant="bodyStrong" numberOfLines={1} style={{ fontSize: 13 }}>
                      {jobLabel(job.kind)}
                    </AppText>
                    <AppText variant="micro" numberOfLines={1} style={{ marginTop: 2 }}>
                      {`${agent?.name ?? 'NOVA'} · ${job.status.toUpperCase()} · ${formatRelative(
                        Date.parse(job.created_at),
                      ).toUpperCase()}`}
                    </AppText>
                  </View>
                  {job.status === 'running' ? (
                    <StatusPill label="Working" color={colors.cyan} />
                  ) : null}
                </View>
              );
            })
          )}
        </Panel>
      </FadeInView>

      <FadeInView delay={220} style={{ marginTop: spacing.xxl }}>
        <SectionHeader
          label="Agent network"
          actionLabel="View all"
          onAction={() => router.push('/agents')}
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: spacing.sm, paddingRight: spacing.xl }}
        >
          {AGENTS.map((agent) => {
            const work = workFor(agent.id);
            return (
              <View key={agent.id} style={{ width: 272 }}>
                <AgentCard
                  agent={agent}
                  compact
                  busy={agentBusy(agent.id)}
                  activity={agentActivity(agent.id)}
                  queued={work.queued}
                  idleLabel={cloudOn ? 'Always on' : 'Ready'}
                  onPress={() => router.push(`/agent/${agent.id}`)}
                />
              </View>
            );
          })}
        </ScrollView>
      </FadeInView>

      <FadeInView delay={260} style={{ marginTop: spacing.xxl }}>
        <SectionHeader label="Operations feed" />
        <Panel padded={false}>
          {cloudOn ? (
            cloud.events.length === 0 ? (
              <AppText variant="caption" style={{ padding: spacing.lg }}>
                No cloud events yet. Run a cycle and the real worker log appears here.
              </AppText>
            ) : (
              cloud.events.slice(0, 5).map((event, index) => (
                <View
                  key={event.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.md,
                    paddingHorizontal: spacing.lg,
                    paddingVertical: spacing.md,
                    borderTopWidth: index === 0 ? 0 : 1,
                    borderTopColor: colors.hairline,
                  }}
                >
                  <Ionicons
                    name={event.level === 'error' ? 'alert-circle-outline' : 'pulse-outline'}
                    size={14}
                    color={event.level === 'error' ? colors.danger : colors.cyan}
                  />
                  <View style={{ flex: 1 }}>
                    <AppText variant="bodyStrong" style={{ fontSize: 13 }} numberOfLines={2}>
                      {event.message}
                    </AppText>
                    {event.kind ? (
                      <AppText variant="micro" style={{ marginTop: 2 }}>
                        {event.kind.toUpperCase()}
                      </AppText>
                    ) : null}
                  </View>
                  <AppText variant="micro">
                    {formatRelative(Date.parse(event.created_at)).toUpperCase()}
                  </AppText>
                </View>
              ))
            )
          ) : localActivity.length === 0 ? (
            <AppText variant="caption" style={{ padding: spacing.lg }}>
              Your workspace log is empty. Real work and cloud events appear here.
            </AppText>
          ) : (
            localActivity.slice(0, 5).map((event, index) => (
              <View
                key={event.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.md,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: colors.hairline,
                }}
              >
                <Ionicons
                  name={ACTIVITY_ICONS[event.kind]}
                  size={14}
                  color={colors.violetBright}
                />
                <View style={{ flex: 1 }}>
                  <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                    {event.label}
                  </AppText>
                  {event.detail ? (
                    <AppText variant="micro" numberOfLines={1} style={{ marginTop: 2 }}>
                      {event.detail}
                    </AppText>
                  ) : null}
                </View>
                <AppText variant="micro">{formatRelative(event.createdAt).toUpperCase()}</AppText>
              </View>
            ))
          )}
        </Panel>
      </FadeInView>
    </Screen>
  );
}
