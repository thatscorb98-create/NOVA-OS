import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { AppText } from '@/components/ui/AppText';
import { Panel } from '@/components/ui/Panel';
import { StatusPill } from '@/components/ui/Bits';
import { colors, radius, spacing } from '@/theme';
import type { Agent } from '@/types/nova';

interface AgentCardProps {
  agent: Agent;
  onPress?: () => void;
  compact?: boolean;
  /** True while this agent is thinking in chat or running a cloud job. */
  busy?: boolean;
  /** Short description of the work in flight, shown instead of "Working". */
  activity?: string | null;
  /** Cloud jobs waiting for this agent. */
  queued?: number;
  /** Shown when the agent has nothing in flight. */
  idleLabel?: string;
}

export function AgentCard({
  agent,
  onPress,
  compact,
  busy = false,
  activity = null,
  queued = 0,
  idleLabel = 'Ready',
}: AgentCardProps) {
  const workload = busy
    ? { label: activity ?? 'Working', color: agent.accent }
    : queued > 0
      ? { label: `${queued} queued`, color: colors.cyan }
      : { label: idleLabel, color: colors.textDim };

  return (
    <Panel onPress={onPress} accent={agent.accent} style={{ padding: spacing.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: `${agent.accent}55`,
            backgroundColor: `${agent.accent}14`,
            alignItems: 'center',
            justifyContent: 'center',
            shadowColor: agent.accent,
            shadowOpacity: 0.4,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 0 },
          }}
        >
          <Ionicons name={agent.icon} size={19} color={agent.accent} />
        </View>

        <View style={{ flex: 1 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.sm,
            }}
          >
            <AppText variant="heading">{agent.name}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              {busy ? <ActivityIndicator size="small" color={agent.accent} /> : null}
              <StatusPill label={workload.label} color={workload.color} />
            </View>
          </View>
          <AppText variant="micro" style={{ color: agent.accent, marginTop: 3, letterSpacing: 1.3 }}>
            {agent.role.toUpperCase()}
          </AppText>
          {!compact ? (
            <AppText variant="caption" numberOfLines={2} style={{ marginTop: spacing.sm }}>
              {agent.tagline}
            </AppText>
          ) : null}
        </View>

        {onPress ? <Ionicons name="chevron-forward" size={15} color={colors.textDim} /> : null}
      </View>
    </Panel>
  );
}
