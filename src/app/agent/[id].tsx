import React, { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Switch, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';

import { AppText } from '@/components/ui/AppText';
import { Chip, StatusPill } from '@/components/ui/Bits';
import { DetailHeader } from '@/components/ui/DetailHeader';
import { FormField } from '@/components/ui/FormField';
import { NeonButton } from '@/components/ui/NeonButton';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { Composer } from '@/components/nova/Composer';
import { MessageBubble } from '@/components/nova/MessageBubble';
import { getAgent, isAgentId } from '@/data/agents';
import { agentCloudWork } from '@/lib/agent-work';
import { formatRelative } from '@/lib/time';
import { useAgentRuntime } from '@/store/agent-runtime';
import { useCloud } from '@/store/cloud-store';
import { useNova } from '@/store/nova-store';
import { colors, radius, spacing } from '@/theme';

type Tab = 'overview' | 'chat';

const TABS: { key: Tab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'chat', label: 'Chat' },
];

const SUGGESTIONS = [
  'What can you do for the business right now?',
  'Review the biggest risk in our current approach.',
  'Help me write a clearer customer offer.',
];

export default function AgentScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const agentId = params.id && isAgentId(params.id) ? params.id : 'nova';
  const agent = getAgent(agentId);

  const { threads, memories, agents, setAgentEnabled, clearThread, addMemory } = useNova();
  const runtime = useAgentRuntime();
  const cloud = useCloud();

  const [tab, setTab] = useState<Tab>('overview');
  const [note, setNote] = useState('');
  const [draft, setDraft] = useState('');

  const chatRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const enabled = agents[agent.id]?.enabled !== false;
  const thread = threads[agent.id] ?? [];
  const notes = memories
    .filter((memory) => memory.agentId === agent.id)
    .slice()
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  const chatting = runtime.isBusy(`agent:${agent.id}`);
  const cloudWork = agentCloudWork(cloud.jobs, agent.id);
  const working = chatting || cloudWork.running;
  const cloudOn = Boolean(cloud.session);
  const workerAlive = Boolean(cloud.health?.worker?.alive);

  const handleToggle = (value: boolean) => {
    setAgentEnabled(agent.id, value);
    Haptics.selectionAsync().catch(() => {});
  };

  const handleSend = () => {
    const text = draft.trim();
    if (!text || chatting || !enabled) return;
    setDraft('');
    void runtime.sendAgentMessage(agent.id, text);
  };

  const handleRemember = () => {
    if (!note.trim()) return;
    addMemory({ text: note, scope: 'agent', kind: 'fact', source: 'user', agentId: agent.id });
    setNote('');
    Haptics.selectionAsync().catch(() => {});
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1 }}>
        <DetailHeader
          title={agent.name}
          subtitle={agent.role}
          right={
            <View style={{ alignItems: 'center', gap: 2 }}>
              <Switch
                value={enabled}
                onValueChange={handleToggle}
                trackColor={{ false: '#1A2036', true: `${agent.accent}99` }}
                thumbColor={enabled ? agent.accent : '#8A93B8'}
                accessibilityLabel={`${enabled ? 'Disable' : 'Enable'} ${agent.name}`}
              />
              <AppText variant="micro" style={{ color: enabled ? agent.accent : colors.textDim }}>
                {enabled ? 'ON' : 'OFF'}
              </AppText>
            </View>
          }
        />

        <View
          style={{
            flexDirection: 'row',
            gap: spacing.xs,
            paddingHorizontal: spacing.xl,
            paddingBottom: spacing.md,
          }}
        >
          {TABS.map((item) => (
            <Pressable
              key={item.key}
              onPress={() => setTab(item.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === item.key }}
              style={({ pressed }) => ({
                flex: 1,
                paddingVertical: 9,
                borderRadius: radius.pill,
                alignItems: 'center',
                borderWidth: 1,
                borderColor: tab === item.key ? `${agent.accent}88` : colors.hairline,
                backgroundColor:
                  tab === item.key ? `${agent.accent}1F` : 'rgba(255,255,255,0.015)',
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <AppText
                variant="micro"
                style={{
                  color: tab === item.key ? agent.accent : colors.textMuted,
                  letterSpacing: 1.2,
                }}
              >
                {item.label.toUpperCase()}
                {item.key === 'chat' ? ` ${thread.length}` : ''}
              </AppText>
            </Pressable>
          ))}
        </View>

        {!enabled ? (
          <View
            style={{
              marginHorizontal: spacing.xl,
              marginBottom: spacing.sm,
              padding: spacing.md,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: `${colors.amber}44`,
              backgroundColor: `${colors.amber}10`,
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
            }}
          >
            <Ionicons name="pause-circle-outline" size={15} color={colors.amber} />
            <AppText variant="caption" style={{ flex: 1, fontSize: 12 }}>
              {agent.name} is disabled. It will not take cloud work or answer here until you turn it
              back on.
            </AppText>
          </View>
        ) : null}

        {tab === 'chat' ? (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: spacing.xl,
                paddingBottom: spacing.sm,
              }}
            >
              <AppText variant="micro">
                {runtime.hasKey ? `LIVE · ${runtime.model.split('/')[1] ?? runtime.model}` : 'CORE OFFLINE'}
              </AppText>
              {thread.length > 0 ? (
                <Pressable
                  onPress={() => {
                    Alert.alert('Clear conversation?', `The chat with ${agent.name} will be erased.`, [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Clear', style: 'destructive', onPress: () => clearThread(agent.id) },
                    ]);
                  }}
                  hitSlop={8}
                >
                  <AppText variant="micro" style={{ color: colors.textMuted }}>
                    CLEAR
                  </AppText>
                </Pressable>
              ) : null}
            </View>

            <ScrollView
              ref={chatRef}
              contentContainerStyle={{
                paddingHorizontal: spacing.xl,
                paddingBottom: spacing.lg,
                gap: spacing.md,
                flexGrow: 1,
              }}
              onContentSizeChange={() => chatRef.current?.scrollToEnd({ animated: true })}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {thread.length === 0 ? (
                <View style={{ gap: spacing.md, paddingTop: spacing.md }}>
                  <Panel accent={agent.accent}>
                    <AppText variant="body" style={{ lineHeight: 21 }}>
                      You are talking directly to {agent.name}. Every reply is a real model call
                      using this agent&apos;s own instructions and memory — no scripted answers.
                    </AppText>
                  </Panel>
                  <View style={{ gap: spacing.sm }}>
                    {SUGGESTIONS.map((suggestion) => (
                      <Pressable
                        key={suggestion}
                        onPress={() => setDraft(suggestion)}
                        style={({ pressed }) => ({
                          padding: spacing.md,
                          borderRadius: radius.md,
                          borderWidth: 1,
                          borderColor: colors.hairline,
                          backgroundColor: 'rgba(255,255,255,0.02)',
                          opacity: pressed ? 0.7 : 1,
                        })}
                      >
                        <AppText variant="caption">{suggestion}</AppText>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : (
                thread.map((message) => <MessageBubble key={message.id} message={message} />)
              )}

              {runtime.streaming?.key === `agent:${agent.id}` &&
              runtime.streaming.text.length > 0 ? (
                <View
                  style={{
                    alignSelf: 'flex-start',
                    maxWidth: '88%',
                    paddingVertical: spacing.md,
                    paddingHorizontal: spacing.md + 2,
                    borderRadius: radius.lg,
                    borderBottomLeftRadius: 6,
                    borderWidth: 1,
                    borderColor: `${agent.accent}44`,
                    backgroundColor: 'rgba(12, 17, 36, 0.95)',
                  }}
                >
                  <View
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4 }}
                  >
                    <Ionicons name={agent.icon} size={10} color={agent.accent} />
                    <AppText variant="micro" style={{ color: agent.accent }}>
                      {agent.name} · STREAMING
                    </AppText>
                  </View>
                  <AppText variant="body" style={{ color: colors.text }}>
                    {runtime.streaming.text}▍
                  </AppText>
                </View>
              ) : null}

              {chatting &&
              !(runtime.streaming?.key === `agent:${agent.id}` && runtime.streaming.text.length > 0) ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                  <ActivityIndicator size="small" color={agent.accent} />
                  <AppText variant="micro">{agent.name} IS THINKING…</AppText>
                </View>
              ) : null}
            </ScrollView>

            <Composer
              value={draft}
              onChangeText={setDraft}
              onSend={handleSend}
              placeholder={enabled ? `Message ${agent.name}…` : `${agent.name} is disabled`}
            />
          </KeyboardAvoidingView>
        ) : (
          <ScrollView
            contentContainerStyle={{
              paddingHorizontal: spacing.xl,
              paddingBottom: spacing.xxxl,
              gap: spacing.lg,
            }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <Panel accent={agent.accent} style={{ alignItems: 'center', paddingVertical: spacing.xxl }}>
              <View
                style={{
                  width: 72,
                  height: 72,
                  borderRadius: radius.xl,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: 1,
                  borderColor: `${agent.accent}66`,
                  backgroundColor: `${agent.accent}14`,
                }}
              >
                <Ionicons name={agent.icon} size={30} color={agent.accent} />
              </View>

              <AppText variant="display" style={{ marginTop: spacing.md, letterSpacing: 3 }}>
                {agent.name}
              </AppText>
              <AppText variant="micro" style={{ color: agent.accent, marginTop: 4 }}>
                {agent.role.toUpperCase()}
              </AppText>

              <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
                <StatusPill
                  label={!enabled ? 'Disabled' : working ? 'Working' : cloudOn ? 'Always on' : 'Ready'}
                  color={!enabled ? colors.textDim : working ? colors.cyan : agent.accent}
                />
                <StatusPill
                  label={cloudOn ? (workerAlive ? 'Loop live' : 'Loop idle') : 'Cloud off'}
                  color={cloudOn && workerAlive ? colors.success : colors.amber}
                />
              </View>

              <AppText variant="caption" align="center" style={{ marginTop: spacing.md }}>
                {agent.description}
              </AppText>
            </Panel>

            <View>
              <SectionHeader label="Always-on role" />
              <Panel accent={cloudWork.running ? colors.cyan : agent.accent} style={{ gap: spacing.md }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                  <Ionicons
                    name={cloudWork.running ? 'sync-circle-outline' : 'infinite-outline'}
                    size={16}
                    color={cloudWork.running ? colors.cyan : agent.accent}
                  />
                  <AppText variant="bodyStrong" style={{ flex: 1, fontSize: 13 }}>
                    {cloudWork.running
                      ? cloudWork.activity ?? 'Working from the cloud queue'
                      : cloudOn
                        ? 'Waiting for the next cloud action'
                        : 'Cloud loop not connected'}
                  </AppText>
                </View>
                <AppText variant="caption">
                  {cloudOn
                    ? 'NOVA chooses the next useful company action and the server worker gives it to this agent. No setup is needed. The loop continues after this phone is closed.'
                    : 'Connect the cloud to let this agent work from the server queue. Chat still works here when the local core key is set.'}
                </AppText>
                {cloudWork.queued > 0 ? (
                  <AppText variant="micro" style={{ color: colors.cyan }}>
                    {cloudWork.queued} JOB{cloudWork.queued === 1 ? '' : 'S'} QUEUED FOR THIS AGENT
                  </AppText>
                ) : null}
                <NeonButton
                  label={cloudOn ? 'Open providers' : 'Connect cloud'}
                  icon={cloudOn ? 'key-outline' : 'cloud-outline'}
                  variant="ghost"
                  onPress={() => router.push(cloudOn ? '/providers' : '/cloud')}
                />
              </Panel>
            </View>

            <View>
              <SectionHeader label="Capabilities" />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {agent.capabilities.map((capability) => (
                  <Chip key={capability} label={capability} color={agent.accent} />
                ))}
              </View>
            </View>

            <View>
              <SectionHeader
                label={`Memory ${notes.length > 0 ? `· ${notes.length}` : ''}`}
                actionLabel="Manage"
                onAction={() => router.push(`/memory?agentId=${agent.id}`)}
              />
              <Panel style={{ gap: spacing.md }}>
                {notes.length === 0 ? (
                  <AppText variant="caption">
                    {agent.name} has not saved anything yet. Notes are written after conversations
                    and whenever you save one here.
                  </AppText>
                ) : (
                  <View style={{ gap: spacing.sm }}>
                    {notes.slice(0, 6).map((entry) => (
                      <View
                        key={entry.id}
                        style={{
                          borderLeftWidth: 2,
                          borderLeftColor: `${agent.accent}66`,
                          paddingLeft: spacing.md,
                          gap: 3,
                        }}
                      >
                        <AppText variant="caption" style={{ fontSize: 12 }}>
                          {entry.text}
                        </AppText>
                        <AppText variant="micro">
                          {entry.kind.toUpperCase()} · {entry.source.toUpperCase()} ·{' '}
                          {formatRelative(entry.updatedAt).toUpperCase()}
                          {entry.pinned ? ' · PINNED' : ''}
                        </AppText>
                      </View>
                    ))}
                  </View>
                )}

                <FormField
                  label="Teach a fact"
                  placeholder="Something this agent should always remember"
                  value={note}
                  onChangeText={setNote}
                  maxLength={400}
                />
                <NeonButton
                  label="Save to memory"
                  icon="bookmark-outline"
                  variant="ghost"
                  onPress={handleRemember}
                  disabled={!note.trim()}
                />
              </Panel>
            </View>
          </ScrollView>
        )}
      </SafeAreaView>
    </View>
  );
}
