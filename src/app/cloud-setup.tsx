import React, { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';

import { AppText } from '@/components/ui/AppText';
import { FormField } from '@/components/ui/FormField';
import { NeonButton } from '@/components/ui/NeonButton';
import { Panel, SectionHeader } from '@/components/ui/Panel';
import { Screen } from '@/components/ui/Screen';
import {
  getCloudConfig,
  testCloudConnection,
  validateCloudConnection,
} from '@/lib/cloud/config';
import { useCloud } from '@/store/cloud-store';
import { colors, radius, spacing } from '@/theme';

const SUPABASE_DASHBOARD = 'https://supabase.com/dashboard';
const SUPABASE_TOKENS = 'https://supabase.com/dashboard/account/tokens';
const GITHUB_SECRETS = 'https://github.com/thatscorb98-create/NOVA-OS/settings/secrets/actions';
const GITHUB_DEPLOY =
  'https://github.com/thatscorb98-create/NOVA-OS/actions/workflows/supabase-deploy.yml';

const SECRETS = ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF', 'SUPABASE_DB_PASSWORD'];

function open(url: string) {
  Linking.openURL(url).catch(() => {});
}

/**
 * Phone-only Supabase setup.
 *
 * The owner never edits `.env`, installs a CLI or runs a command: the database
 * and functions are deployed by the repository's GitHub workflow, and the two
 * public values are pasted here and kept on the device.
 */
export default function CloudSetupScreen() {
  const cloud = useCloud();
  const router = useRouter();
  const initial = getCloudConfig();

  const [url, setUrl] = useState(initial.url);
  const [key, setKey] = useState(initial.key);
  const [testing, setTesting] = useState(false);
  const [connected, setConnected] = useState(cloud.configured);
  const [error, setError] = useState<string | null>(null);

  const saveAndTest = async () => {
    const invalid = validateCloudConnection(url, key);
    if (invalid) {
      setError(invalid);
      return;
    }

    setTesting(true);
    setError(null);

    const unreachable = await testCloudConnection(url, key);
    if (unreachable) {
      setError(unreachable);
      setTesting(false);
      return;
    }

    const result = await cloud.configure(url, key);
    setTesting(false);

    if (!result.ok) {
      setError(result.error ?? 'Could not save the connection.');
      return;
    }

    setConnected(true);
  };

  const forget = () => {
    Alert.alert(
      'Forget this project?',
      'The app returns to offline mode and you are signed out. The Supabase project itself is not changed.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Forget',
          style: 'destructive',
          onPress: () => {
            void cloud.disconnect().then(() => {
              setConnected(false);
              setUrl('');
              setKey('');
            });
          },
        },
      ],
    );
  };

  return (
    <Screen
      eyebrow="Nova OS"
      title="Cloud setup"
      subtitle="Connect Supabase from this phone, without a terminal."
      scroll={false}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: spacing.xl,
            paddingBottom: spacing.xxxl,
            gap: spacing.lg,
          }}
        >
          <Panel style={{ gap: spacing.sm }}>
            <AppText variant="caption">
              Four short steps. The first two happen on the Supabase website; the last two happen
              here. Nothing is sent, charged or enabled by connecting a project.
            </AppText>
          </Panel>

          <SectionHeader label="Step 1 · The project" />
          <Panel style={{ gap: spacing.md }}>
            <AppText variant="caption">
              Create a project at supabase.com. If the dashboard already shows a project with a URL
              like `https://abcdefghijklmnop.supabase.co`, this step is done.
            </AppText>
            <NeonButton
              label="Open Supabase"
              icon="open-outline"
              variant="ghost"
              onPress={() => open(SUPABASE_DASHBOARD)}
            />
          </Panel>

          <SectionHeader label="Step 2 · The backend" />
          <Panel style={{ gap: spacing.md }}>
            <AppText variant="caption">
              Supabase starts empty. NOVA needs its tables, queue, audit and three small server
              functions. This one-time setup runs on GitHub&apos;s servers — you do not install
              anything or type a command.
            </AppText>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                1. Make an access token
              </AppText>
              <AppText variant="caption">
                Supabase → your account → Access Tokens → Generate new token. Copy it when it
                appears; it is shown once.
              </AppText>
              <NeonButton
                label="Open access tokens"
                icon="key-outline"
                variant="ghost"
                onPress={() => open(SUPABASE_TOKENS)}
              />
            </View>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                2. Know your project ref
              </AppText>
              <AppText variant="caption">
                It is the part of your Project URL before `.supabase.co`. In
                `https://abcdefghijklmnop.supabase.co` the ref is `abcdefghijklmnop`.
              </AppText>
            </View>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                3. Have your database password
              </AppText>
              <AppText variant="caption">
                The password you chose when the project was created. If you do not remember it,
                reset it at Project Settings → Database. Resetting does not delete data.
              </AppText>
            </View>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="bodyStrong" style={{ fontSize: 13 }}>
                4. Add three GitHub secrets
              </AppText>
              <AppText variant="caption">
                GitHub → Settings → Secrets and variables → Actions → New repository secret. The
                names must match exactly:
              </AppText>
              {SECRETS.map((name) => (
                <View
                  key={name}
                  style={{
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    borderRadius: radius.sm,
                    borderWidth: 1,
                    borderColor: colors.hairline,
                    backgroundColor: 'rgba(255,255,255,0.03)',
                  }}
                >
                  <AppText variant="bodyStrong" style={{ fontSize: 12.5 }}>
                    {name}
                  </AppText>
                </View>
              ))}
              <View style={{ gap: spacing.sm, marginTop: spacing.xs }}>
                <NeonButton
                  label="Open GitHub secrets"
                  icon="logo-github"
                  variant="ghost"
                  onPress={() => open(GITHUB_SECRETS)}
                />
                <NeonButton
                  label="Open deploy workflow"
                  icon="play-circle-outline"
                  variant="ghost"
                  onPress={() => open(GITHUB_DEPLOY)}
                />
              </View>
            </View>

            <AppText variant="caption">
              On the workflow page press Run workflow → Deploy Supabase backend. When it shows a
              green check, come back to this screen. It applies every migration and deploys the
              functions; the first run takes a few minutes.
            </AppText>
          </Panel>

          <SectionHeader label="Step 3 · Connect this app" />
          <Panel style={{ gap: spacing.md }}>
            <AppText variant="caption">
              In Supabase press Connect at the top of the project and copy two values:
            </AppText>
            <View style={{ gap: spacing.xs }}>
              <AppText variant="caption">
                <AppText variant="bodyStrong" style={{ fontSize: 12.5 }}>
                  Project URL
                </AppText>{' '}
                — the address shown at the top, ending in `.supabase.co`.
              </AppText>
              <AppText variant="caption">
                <AppText variant="bodyStrong" style={{ fontSize: 12.5 }}>
                  Publishable key
                </AppText>{' '}
                — starts with `sb_publishable_`. Older projects call it the anon key; both work.
              </AppText>
            </View>

            <FormField
              label="Project URL"
              placeholder="https://abcdefghijklmnop.supabase.co"
              value={url}
              onChangeText={setUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              maxLength={300}
            />
            <FormField
              label="Publishable key"
              placeholder="sb_publishable_…"
              value={key}
              onChangeText={setKey}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={400}
            />

            {error ? (
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                <Ionicons name="alert-circle" size={15} color={colors.danger} style={{ marginTop: 1 }} />
                <AppText variant="caption" style={{ flex: 1, color: colors.danger }}>
                  {error}
                </AppText>
              </View>
            ) : null}

            <NeonButton
              label={connected ? 'Update connection' : 'Save and test connection'}
              icon="checkmark-circle-outline"
              onPress={() => void saveAndTest()}
              loading={testing}
              disabled={!url.trim() || !key.trim()}
            />

            <AppText variant="micro" style={{ letterSpacing: 0.4 }}>
              THE PUBLISHABLE KEY IS PUBLIC AND SAFE ON THE PHONE. ROW LEVEL SECURITY LIMITS EVERY
              ROW TO THE SIGNED-IN OWNER. A SERVICE-ROLE KEY IS NEVER STORED HERE.
            </AppText>
          </Panel>

          {connected ? (
            <Panel accent={colors.success} style={{ gap: spacing.sm }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                <AppText variant="bodyStrong">CONNECTED</AppText>
              </View>
              <AppText variant="caption">
                This app can reach the project. Continue to Cloud to create the owner account; the
                first account owns the workspace.
              </AppText>
              <AppText variant="caption" style={{ color: colors.amber }}>
                If Step 2 has not run yet, sign in will work but the queue and audit will report
                missing tables. Run the workflow first.
              </AppText>
              <NeonButton
                label="Continue to Cloud"
                icon="arrow-forward-outline"
                onPress={() => router.replace('/cloud')}
              />
              <Pressable onPress={forget} hitSlop={8} style={{ paddingVertical: spacing.xs }}>
                <AppText variant="micro" style={{ color: colors.danger }}>
                  FORGET THIS PROJECT
                </AppText>
              </Pressable>
            </Panel>
          ) : null}

          <SectionHeader label="Step 4 · The owner account" />
          <Panel>
            <AppText variant="caption">
              Back on the Cloud screen, use Create owner account with your email and a password.
              Supabase may send a confirmation email before the first sign in. The first account
              becomes the owner; nobody else can read its rows.
            </AppText>
          </Panel>

          <AppText variant="micro" align="center" style={{ letterSpacing: 0.4 }}>
            NOTHING IS EMAILED, CHARGED OR PUBLISHED BY THIS SETUP.
          </AppText>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
