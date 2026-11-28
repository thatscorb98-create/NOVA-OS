import React from 'react';
import { Pressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { AppText } from '@/components/ui/AppText';
import { Panel } from '@/components/ui/Panel';
import { colors, radius, spacing } from '@/theme';
import { formatRelative } from '@/lib/time';
import type { Project } from '@/types/nova';

interface ProjectCardProps {
  project: Project;
  memoryCount?: number;
  onOpenMemory?: () => void;
  onDelete: () => void;
}

export function ProjectCard({
  project,
  memoryCount = 0,
  onOpenMemory,
  onDelete,
}: ProjectCardProps) {
  return (
    <Panel accent={project.accent} style={{ padding: spacing.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}>
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: radius.sm,
            backgroundColor: `${project.accent}1A`,
            borderWidth: 1,
            borderColor: `${project.accent}44`,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="layers-outline" size={16} color={project.accent} />
        </View>

        <View style={{ flex: 1 }}>
          <AppText variant="heading">{project.name}</AppText>
          {project.description ? (
            <AppText variant="caption" numberOfLines={2} style={{ marginTop: 4 }}>
              {project.description}
            </AppText>
          ) : null}
        </View>

        <Pressable
          onPress={onDelete}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={`Delete project ${project.name}`}
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <Ionicons name="trash-outline" size={16} color={colors.textDim} />
        </Pressable>
      </View>

      <View
        style={{
          marginTop: spacing.lg,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        {onOpenMemory ? (
          <Pressable
            onPress={onOpenMemory}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Open memory for project ${project.name}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
          >
            <Ionicons name="library-outline" size={11} color={project.accent} />
            <AppText variant="micro" style={{ color: project.accent }}>
              {memoryCount} MEMORY
            </AppText>
          </Pressable>
        ) : (
          <View />
        )}

        <AppText variant="micro">{formatRelative(project.createdAt).toUpperCase()}</AppText>
      </View>
    </Panel>
  );
}
