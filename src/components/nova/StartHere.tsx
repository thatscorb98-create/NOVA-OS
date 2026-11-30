import React from 'react';
import { Pressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { AppText } from '@/components/ui/AppText';
import { NeonButton } from '@/components/ui/NeonButton';
import { Panel } from '@/components/ui/Panel';
import { StatusDot } from '@/components/ui/Bits';
import { colors, radius, spacing } from '@/theme';
import type { IconName } from '@/types/nova';

/**
 * The one place that answers "what do I do now?".
 *
 * The Company screen holds discovery, the engine switches, the catalog and the
 * lead register. Instead of the owner working out which of those panels to touch,
 * this card reads the same settings the engine does, names the single next step
 * and puts every other screen one tap away.
 *
 * It reports state; it never claims work happened. A step is only marked done
 * when the stored state says so.
 */

interface Shortcut {
  label: string;
  route: string;
  icon: IconName;
}

const SHORTCUTS: Shortcut[] = [
  { label: 'Pipeline', route: '/pipeline', icon: 'git-branch-outline' },
  { label: 'Outreach', route: '/outreach', icon: 'send-outline' },
  { label: 'Quotes', route: '/quotes', icon: 'document-text-outline' },
  { label: 'Finance', route: '/finance', icon: 'cash-outline' },
  { label: 'Studio', route: '/studio', icon: 'color-wand-outline' },
  { label: 'Delivery', route: '/delivery', icon: 'cube-outline' },
];

export interface StartHereProps {
  signedIn: boolean;
  pricedServices: number;
  discoveryEnabled: boolean;
  autoSend: boolean;
  mode: string;
  leads: number;
  dealsWon: number;
  running: boolean;
  starting: boolean;
  onStart: () => void;
  onRunCycle: () => void;
  onOpen: (route: string) => void;
}

export function StartHere({
  signedIn,
  pricedServices,
  discoveryEnabled,
  autoSend,
  mode,
  leads,
  dealsWon,
  running,
  starting,
  onStart,
  onRunCycle,
  onOpen,
}: StartHereProps) {
  const armed = discoveryEnabled && autoSend && mode !== 'paused';

  const steps: { title: string; body: string; done: boolean }[] = [
    {
      title: 'Price one service',
      body: 'NOVA never invents a price. Scroll to Service catalog, type a price and tap Save & enable. That one priced service is what every quote and email refers to.',
      done: pricedServices > 0,
    },
    {
      title: 'Start the engine',
      body: 'One switch arms discovery, cold email, production and auto-send at 10 leads and 10 emails a day. Every send still needs a verified sender, room under the cap and no opt-out.',
      done: armed,
    },
    {
      title: 'Let the loop find real businesses',
      body: 'The scheduler wakes the worker every five minutes. ATLAS searches, SENTINEL verifies, STERLING scores. Nothing appears here that a provider did not return.',
      done: leads > 0,
    },
    {
      title: 'Read the first reply and close',
      body: 'Replies land in Mail and Outreach. A yes becomes a quote with an acceptance link, then a Stripe checkout, then files, QA and delivery — each stage behind its own gate.',
      done: dealsWon > 0,
    },
  ];

  const nextIndex = steps.findIndex((step) => !step.done);
  const complete = nextIndex === -1;
  const step = complete ? null : steps[nextIndex];

  const headline = !signedIn
    ? 'Sign in to the cloud first'
    : armed && running
      ? 'The engine is running'
      : armed
        ? 'The engine is armed'
        : 'The engine is stopped';

  return (
    <Panel accent={complete ? colors.success : armed ? colors.cyan : colors.violet} style={{ gap: spacing.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <StatusDot color={armed ? colors.success : colors.amber} size={7} />
        <AppText variant="micro" style={{ flex: 1, letterSpacing: 1.6 }}>
          START HERE
        </AppText>
        <AppText variant="micro" style={{ letterSpacing: 0.6 }}>
          {complete ? 'ALL STEPS DONE' : `STEP ${nextIndex + 1} OF ${steps.length}`}
        </AppText>
      </View>

      <AppText variant="heading">{complete ? 'First deal in motion' : step?.title}</AppText>

      <AppText variant="caption">
        {complete
          ? 'Keep the caps low until the Profit engine panel below shows enough sends to trust the reply rate. Raising volume before then only multiplies an unmeasured funnel.'
          : step?.body}
      </AppText>

      {!signedIn ? (
        <NeonButton
          label="Open cloud sign-in"
          icon="cloud-outline"
          onPress={() => onOpen('/cloud')}
        />
      ) : complete ? (
        <NeonButton
          label="Open the pipeline"
          icon="git-branch-outline"
          variant="ghost"
          onPress={() => onOpen('/pipeline')}
        />
      ) : nextIndex === 1 ? (
        <NeonButton
          label={starting ? 'Starting…' : 'Start · 10 leads + 10 emails a day'}
          icon="flash-outline"
          onPress={onStart}
          loading={starting}
        />
      ) : nextIndex === 2 ? (
        <NeonButton
          label="Run one cycle now"
          icon="play-outline"
          variant="ghost"
          onPress={onRunCycle}
          loading={running}
        />
      ) : (
        <NeonButton
          label="Open Mail"
          icon="mail-outline"
          variant="ghost"
          onPress={() => onOpen('/mail')}
        />
      )}

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
          {headline.toUpperCase()}
        </AppText>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.hairline }} />
        <Pressable onPress={() => onOpen('/providers')} hitSlop={8}>
          <AppText variant="micro" style={{ color: colors.textMuted }}>
            LIMITS &amp; INBOX
          </AppText>
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs + 2 }}>
        {steps.map((item, index) => (
          <View
            key={item.title}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              paddingHorizontal: spacing.sm + 2,
              paddingVertical: 5,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: item.done ? `${colors.success}55` : colors.hairline,
              backgroundColor: item.done ? `${colors.success}12` : 'transparent',
            }}
          >
            <Ionicons
              name={item.done ? 'checkmark-circle' : 'ellipse-outline'}
              size={11}
              color={item.done ? colors.success : colors.textDim}
            />
            <AppText
              variant="micro"
              style={{ color: item.done ? colors.success : colors.textDim, letterSpacing: 0.3 }}
            >
              {`${index + 1} · ${item.title.toUpperCase()}`}
            </AppText>
          </View>
        ))}
      </View>

      <View style={{ borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: spacing.md }}>
        <AppText variant="micro" style={{ letterSpacing: 1.2, marginBottom: spacing.sm }}>
          EVERY OTHER SCREEN
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs + 2 }}>
          {SHORTCUTS.map((shortcut) => (
            <Pressable
              key={shortcut.route}
              onPress={() => onOpen(shortcut.route)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${shortcut.label}`}
              style={({ pressed }) => ({
                flexGrow: 1,
                flexBasis: '31%',
                minWidth: 96,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: spacing.sm + 2,
                paddingVertical: spacing.sm + 2,
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.hairline,
                backgroundColor: pressed ? 'rgba(255,255,255,0.05)' : 'transparent',
              })}
            >
              <Ionicons name={shortcut.icon} size={13} color={colors.violetBright} />
              <AppText variant="micro" style={{ fontSize: 10, letterSpacing: 0.3 }}>
                {shortcut.label.toUpperCase()}
              </AppText>
            </Pressable>
          ))}
        </View>
      </View>
    </Panel>
  );
}
