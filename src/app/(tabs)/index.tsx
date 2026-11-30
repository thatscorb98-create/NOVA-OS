import React from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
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
import { ProjectCard } from '@/components/nova/ProjectCard';
import { AGENTS, getAgent } from '@/data/agents';
import { agentCloudWork, jobAgent, jobLabel } from '@/lib/agent-work';
import { formatRelative } from '@/lib/time';
import { useAgentRuntime } from '@/store/agent-runtime';
import { useCloud } from '@/store/cloud-store';
import { useNova } from '@/store/nova-store';
import { colors, spacing } from '@/theme';
import type { ActivityEvent, IconName, Project } from '@/types/nova';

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
  const { activity, memories, projects, deleteProject } = useNova();
  const runtime = useAgentRuntime();
  const cloud = useCloud();

  const cloudOn = Boolean(cloud.session);
  const localActivity = activity.filter((event) => event.kind !== 'mission');
  const workerAlive = Boolean(cloud.health?.worker?.alive);
  const mode = cloud.health?.settings?.autonomy_mode?.toUpperCase() ?? 'OFFLINE';
  const runningJobs = cloud.jobs.filter((job) => job.status === 'running').length;
  const queuedJobs = cloud.health?.queue.queued ?? 0;

  // Profit Engine widget: the same counts the Company dashboard reads.
  const metrics = cloud.metrics;
  const engineRunning = Boolean(
    cloud.health?.settings?.discovery_enabled &&
      cloud.health?.settings?.auto_send_outreach &&
      cloud.health?.settings?.autonomy_mode !== 'paused',
  );
  const revenueWeek = metrics ? `$${Math.round(metrics.revenue_cents_week / 100)}` : '—';

  // The job row only knows the job succeeded; the decision is what says whether
  // the cycle actually did anything. Show it here, where the owner looks first.
  const lastCycle = cloud.companyCycles[0] ?? null;
  const cycleCounts = (lastCycle?.detail?.counts ?? null) as Record<string, unknown> | null;
  const cycleReason =
    lastCycle && typeof lastCycle.detail?.reason === 'string'
      ? lastCycle.detail.reason
      : Array.isArray(lastCycle?.detail?.holds) && lastCycle.detail.holds.length > 0
        ? String((lastCycle.detail.holds as unknown[])[0])
        : null;
  const cycleCount = (key: string): string | null =>
    cycleCounts && typeof cycleCounts[key] === 'number' ? String(cycleCounts[key]) : null;
  const leadsToday = cycleCount('leadsToday');
  const leadCap = cycleCount('dailyLeadCap');
  const discoveryToday = cycleCount('discoveryToday');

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
      ? 'The company loop is live. Agents pull work from the queue automatically.'
      : 'The cloud is connected. Wake the worker and the queue takes over.';

  const handleDeleteProject = (project: Project) => {
    Alert.alert(
      'Delete project?',
      `"${project.name}" will be removed. Its saved memory stays, but it will no longer be linked.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => deleteProject(project) },
      ],
    );
  };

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

      <FadeInView delay={95} style={{ marginTop: spacing.md }}>
        <Panel onPress={() => router.push('/company')} style={{ paddingVertical: spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <StatusDot color={engineRunning ? colors.success : colors.amber} size={5} />
            <AppText variant="micro" style={{ letterSpacing: 0.6 }}>
              {engineRunning ? 'PROFIT ENGINE · RUNNING' : 'PROFIT ENGINE · STOPPED'}
            </AppText>
            <AppText variant="micro" style={{ flex: 1, textAlign: 'right' }}>
              {metrics
                ? `REPLY ${metrics.reply_rate === null ? '—' : `${Math.round(metrics.reply_rate * 100)}%`} · CLOSE ${metrics.close_rate === null ? '—' : `${Math.round(metrics.close_rate * 100)}%`}`
                : 'NO NUMBERS YET'}
            </AppText>
            <Ionicons name="chevron-forward" size={13} color={colors.textDim} />
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.md, marginTop: spacing.sm }}>
            {[
              { label: 'LEADS TODAY', value: metrics ? String(metrics.leads_today) : '—' },
              { label: 'EMAILS · 7D', value: metrics ? String(metrics.emails_sent_week) : '—' },
              { label: 'CLOSED · 7D', value: metrics ? String(metrics.deals_won_week) : '—' },
              { label: 'REVENUE · 7D', value: revenueWeek },
            ].map((item) => (
              <View key={item.label} style={{ flex: 1, gap: 2 }}>
                <AppText variant="bodyStrong" style={{ fontSize: 15 }}>
                  {item.value}
                </AppText>
                <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                  {item.label}
                </AppText>
              </View>
            ))}
          </View>
        </Panel>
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
              label="Company"
              icon="briefcase-outline"
              onPress={() => router.push('/company')}
            />
          </View>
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
              label="Limits"
              icon="key-outline"
              variant="ghost"
              onPress={() => router.push('/providers')}
            />
          </View>
        </View>
      </FadeInView>

      <FadeInView delay={150} style={{ marginTop: spacing.lg }}>
        <SectionHeader
          label={`Projects · ${projects.length}`}
          actionLabel="New project"
          onAction={() => router.push('/project-new')}
        />
        {projects.length === 0 ? (
          <Panel>
            <EmptyState
              compact
              icon="layers-outline"
              title="No projects yet"
              body="A project keeps related memory and business context together while the company loop works."
              actionLabel="Create project"
              onAction={() => router.push('/project-new')}
            />
          </Panel>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {projects.slice(0, 4).map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                memoryCount={memories.filter((memory) => memory.projectId === project.id).length}
                onOpenMemory={() => router.push(`/memory?projectId=${project.id}`)}
                onDelete={() => handleDeleteProject(project)}
              />
            ))}
          </View>
        )}
      </FadeInView>

      {cloudOn && lastCycle ? (
        <FadeInView delay={160} style={{ marginTop: spacing.lg }}>
          <Panel
            accent={
              lastCycle.status === 'action'
                ? colors.success
                : lastCycle.status === 'paused'
                  ? colors.amber
                  : colors.violet
            }
            onPress={() => router.push('/cloud')}
            style={{ gap: spacing.sm }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusDot
                color={lastCycle.status === 'action' ? colors.success : colors.amber}
                size={5}
              />
              <AppText variant="micro" style={{ flex: 1, letterSpacing: 0.8 }}>
                LAST CYCLE · {lastCycle.status.toUpperCase()} · {lastCycle.decision.toUpperCase()}
              </AppText>
              <AppText variant="micro">
                {formatRelative(Date.parse(lastCycle.created_at)).toUpperCase()}
              </AppText>
            </View>
            <AppText variant="caption" style={{ lineHeight: 19 }}>
              {cycleReason ??
                (lastCycle.status === 'action'
                  ? 'The cycle queued one unit of work; the worker runs it next.'
                  : 'The cycle recorded why it could not act. Open Cloud for the full decision trail.')}
            </AppText>
            {leadsToday !== null || leadCap !== null ? (
              <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
                {`LEADS TODAY ${leadsToday ?? '?'} OF CAP ${leadCap ?? '?'} · DISCOVERY RUNS TODAY ${
                  discoveryToday ?? '?'
                } (ONE PER DAY)`}
              </AppText>
            ) : null}
          </Panel>
        </FadeInView>
      ) : null}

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
                <Pressable
                  key={job.id}
                  onPress={() => router.push('/activity')}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.md,
                    paddingHorizontal: spacing.lg,
                    paddingVertical: spacing.md,
                    borderTopWidth: index === 0 ? 0 : 1,
                    borderTopColor: colors.hairline,
                    opacity: pressed ? 0.7 : 1,
                  })}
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
                  ) : (
                    <Ionicons name="chevron-forward" size={13} color={colors.textDim} />
                  )}
                </Pressable>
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
        <SectionHeader
          label="Operations feed"
          actionLabel="Activity"
          onAction={() => router.push('/activity')}
        />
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
