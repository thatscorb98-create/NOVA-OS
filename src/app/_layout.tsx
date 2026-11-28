import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { useFonts } from 'expo-font';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
} from '@expo-google-fonts/inter';
import {
  SpaceGrotesk_400Regular,
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
} from '@expo-google-fonts/space-grotesk';

import { AgentRuntimeProvider } from '@/store/agent-runtime';
import { CloudProvider } from '@/store/cloud-store';
import { NovaProvider } from '@/store/nova-store';
import { colors } from '@/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ duration: 500, fade: true });

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    SpaceGrotesk_400Regular,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hide();
    }
  }, [fontsLoaded, fontError]);

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.bg).catch(() => {});
  }, []);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <NovaProvider>
          <CloudProvider>
            <AgentRuntimeProvider>
              <StatusBar style="light" />
              <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: colors.bg },
                animation: 'fade',
              }}
            >
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="agent/[id]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="mission/[id]" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="memory" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="cloud" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="cloud-setup" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="company" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="outreach" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="mail" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="providers" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="quotes" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="pipeline" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="delivery" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="studio" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="finance" options={{ animation: 'slide_from_right' }} />
              <Stack.Screen
                name="core"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen
                name="mission-new"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen
                name="project-new"
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              </Stack>
            </AgentRuntimeProvider>
          </CloudProvider>
        </NovaProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
