import React from 'react';
import { Alert, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Screen } from '@/components/ui/Screen';
import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/ui/FadeInView';
import { IconButton } from '@/components/ui/IconButton';
import { ProjectCard } from '@/components/nova/ProjectCard';
import { useNova } from '@/store/nova-store';
import { spacing } from '@/theme';
import type { Project } from '@/types/nova';

export default function ProjectsScreen() {
  const router = useRouter();
  const { projects, memories, deleteProject } = useNova();

  const handleDelete = (project: Project) => {
    Alert.alert(
      'Delete project?',
      `"${project.name}" will be removed. Its saved memory stays, but it will no longer be linked.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => deleteProject(project) },
      ],
    );
  };

  return (
    <Screen
      eyebrow="Portfolio"
      title="Projects"
      subtitle="Group memory and outcomes into the themes they serve."
      right={
        <IconButton icon="add" label="Create project" onPress={() => router.push('/project-new')} />
      }
    >
      {projects.length === 0 ? (
        <FadeInView>
          <EmptyState
            icon="layers-outline"
            title="No projects yet"
            body="A project keeps related memory and business context together as the network works."
            actionLabel="Create project"
            onAction={() => router.push('/project-new')}
          />
        </FadeInView>
      ) : (
        <View style={{ gap: spacing.sm }}>
          {projects.map((project, index) => (
            <FadeInView key={project.id} delay={Math.min(index * 50, 200)}>
              <ProjectCard
                project={project}
                memoryCount={memories.filter((memory) => memory.projectId === project.id).length}
                onOpenMemory={() => router.push(`/memory?projectId=${project.id}`)}
                onDelete={() => handleDelete(project)}
              />
            </FadeInView>
          ))}
        </View>
      )}

      <AppText variant="micro" style={{ marginTop: spacing.xl, lineHeight: 16 }}>
        PROJECTS HOLD CONTEXT AND MEMORY. THE CLOUD LOOP DOES THE WORK; THERE IS NO MISSION TO
        CREATE OR LINK.
      </AppText>
    </Screen>
  );
}
