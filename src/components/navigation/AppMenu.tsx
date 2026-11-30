import React from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';

import { AppText } from '@/components/ui/AppText';
import { colors, radius, spacing } from '@/theme';
import type { IconName } from '@/types/nova';

/**
 * The app legend.
 *
 * The company has more screens than a five-item tab bar can hold, and several
 * of them (pipeline, quotes, delivery, studio) used to be reachable only after
 * opening Company and then one of its panels. This sheet lists every screen
 * once, grouped by the part of the company it serves, and opens it in one tap.
 */

interface MenuEntry {
  label: string;
  route: string;
  icon: IconName;
  hint: string;
}

interface MenuSection {
  title: string;
  blurb: string;
  color: string;
  items: MenuEntry[];
}

const SECTIONS: MenuSection[] = [
  {
    title: 'Command',
    blurb: 'What you look at and what you talk to',
    color: colors.violet,
    items: [
      { label: 'Command Center', route: '/', icon: 'grid-outline', hint: 'Ops, cycles, projects, feed' },
      { label: 'Chat', route: '/chat', icon: 'sparkles-outline', hint: 'Talk to NOVA' },
      { label: 'Agents', route: '/agents', icon: 'people-outline', hint: 'The six specialists' },
    ],
  },
  {
    title: 'Company',
    blurb: 'Discovery, customers and paid work',
    color: colors.cyan,
    items: [
      { label: 'Company', route: '/company', icon: 'briefcase-outline', hint: 'Leads, discovery, catalog' },
      { label: 'Pipeline', route: '/pipeline', icon: 'git-branch-outline', hint: 'Deals by stage' },
      { label: 'Outreach', route: '/outreach', icon: 'send-outline', hint: 'Drafts and approvals' },
      { label: 'Mail', route: '/mail', icon: 'mail-outline', hint: 'Switch, sender, inbox' },
      { label: 'Quotes', route: '/quotes', icon: 'document-text-outline', hint: 'Scope, price, terms' },
      { label: 'Finance', route: '/finance', icon: 'cash-outline', hint: 'Orders and expenses' },
      { label: 'Delivery', route: '/delivery', icon: 'cube-outline', hint: 'Links and hand-over' },
      { label: 'Studio', route: '/studio', icon: 'color-wand-outline', hint: 'Production and QA' },
    ],
  },
  {
    title: 'Workspace',
    blurb: 'What the phone keeps for you',
    color: colors.emerald,
    items: [
      { label: 'Memory', route: '/memory', icon: 'library-outline', hint: 'Saved facts and decisions' },
      { label: 'New project', route: '/project-new', icon: 'add-circle-outline', hint: 'Group work and memory' },
      { label: 'System', route: '/system', icon: 'settings-outline', hint: 'Build, storage, reset' },
    ],
  },
  {
    title: 'Cloud',
    blurb: 'The loop that runs with the phone closed',
    color: colors.amber,
    items: [
      { label: 'Cloud', route: '/cloud', icon: 'cloud-outline', hint: 'Queue, modes, audit' },
      { label: 'Providers', route: '/providers', icon: 'key-outline', hint: 'Keys and readiness' },
      { label: 'Core', route: '/core', icon: 'hardware-chip-outline', hint: 'Model and API key' },
      { label: 'Cloud setup', route: '/cloud-setup', icon: 'link-outline', hint: 'Project URL and key' },
    ],
  },
];

export function AppMenu({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();

  const go = (route: string) => {
    Haptics.selectionAsync().catch(() => {});
    onClose();
    router.push(route);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close the menu"
        style={{ flex: 1, backgroundColor: 'rgba(2, 3, 8, 0.78)' }}
      >
        <Pressable
          onPress={(event) => event.stopPropagation()}
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            maxHeight: '88%',
            backgroundColor: colors.bgElevated,
            borderTopLeftRadius: radius.lg,
            borderTopRightRadius: radius.lg,
            borderTopWidth: 1,
            borderColor: colors.panelBorder,
            paddingBottom: Math.max(insets.bottom, spacing.md),
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: spacing.md,
              paddingHorizontal: spacing.xl,
              paddingTop: spacing.lg,
              paddingBottom: spacing.md,
              borderBottomWidth: 1,
              borderBottomColor: colors.hairline,
            }}
          >
            <View style={{ flex: 1 }}>
              <AppText variant="micro" style={{ letterSpacing: 2, color: colors.violetBright }}>
                LEGEND
              </AppText>
              <AppText variant="heading" style={{ marginTop: 4 }}>
                Every screen
              </AppText>
              <AppText variant="caption" style={{ marginTop: 4 }}>
                Grouped by the part of the company it serves. One tap, no buried options.
              </AppText>
            </View>
            <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ padding: spacing.xl, gap: spacing.xl }}
          >
            {SECTIONS.map((section) => (
              <View key={section.title}>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                    marginBottom: spacing.sm,
                  }}
                >
                  <View
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: 3,
                      backgroundColor: section.color,
                    }}
                  />
                  <AppText variant="label" style={{ color: section.color, letterSpacing: 1.4 }}>
                    {section.title.toUpperCase()}
                  </AppText>
                  <AppText variant="micro" numberOfLines={1} style={{ flex: 1 }}>
                    {section.blurb.toUpperCase()}
                  </AppText>
                </View>

                <View
                  style={{
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: colors.hairline,
                    overflow: 'hidden',
                  }}
                >
                  {section.items.map((item, index) => {
                    const active =
                      item.route === '/'
                        ? pathname === '/'
                        : pathname === item.route || pathname.startsWith(`${item.route}/`);

                    return (
                      <Pressable
                        key={item.route}
                        onPress={() => go(item.route)}
                        accessibilityRole="button"
                        accessibilityLabel={item.label}
                        style={({ pressed }) => ({
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: spacing.md,
                          paddingHorizontal: spacing.md,
                          paddingVertical: spacing.md,
                          borderTopWidth: index === 0 ? 0 : 1,
                          borderTopColor: colors.hairline,
                          backgroundColor: active
                            ? `${section.color}14`
                            : pressed
                              ? 'rgba(255,255,255,0.04)'
                              : 'transparent',
                        })}
                      >
                        <View
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: radius.sm,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: `${section.color}14`,
                            borderWidth: 1,
                            borderColor: `${section.color}33`,
                          }}
                        >
                          <Ionicons name={item.icon} size={14} color={section.color} />
                        </View>

                        <View style={{ flex: 1 }}>
                          <AppText variant="bodyStrong" style={{ fontSize: 13.5 }}>
                            {item.label}
                          </AppText>
                          <AppText variant="micro" numberOfLines={1} style={{ marginTop: 2 }}>
                            {item.hint}
                          </AppText>
                        </View>

                        {active ? (
                          <AppText variant="micro" style={{ color: section.color }}>
                            HERE
                          </AppText>
                        ) : (
                          <Ionicons name="chevron-forward" size={13} color={colors.textDim} />
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))}

            <AppText variant="micro" align="center" style={{ letterSpacing: 0.6 }}>
              HOME · CHAT · AGENTS · COMPANY · SYSTEM ARE THE FIVE TABS. EVERYTHING ELSE IS HERE.
            </AppText>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
