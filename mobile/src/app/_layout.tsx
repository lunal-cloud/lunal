import { ClerkProvider, useAuth } from '@clerk/expo'
import { tokenCache } from '@clerk/expo/token-cache'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { reloadAppAsync } from 'expo'
import { useFonts } from 'expo-font'
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import * as WebBrowser from 'expo-web-browser'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { StyleSheet, useColorScheme, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { bottomSheet } from '@/components/BottomSheet'
import { SheetHost } from '@/components/Sheet'
import Button from '@/components/Button'
import { Text } from '@/components/Text'
import { PurchasesProvider } from '@/hooks/usePurchases'
import { clerkPublishableKey } from '@/lib/config'
import { applyAppearance, clearPrefs } from '@/lib/prefs'
import { leavePush } from '@/lib/push'
import { forgetQueries, keepQueries, restoreQueries } from '@/lib/queryCache'
import { sansFont, useColors } from '@/lib/theme'

/** A link opened from outside still has the app under it, so Back goes somewhere. */
export const unstable_settings = { anchor: '(app)' }

// On web, Google and GitHub sign in in a popup that lands on /sso-callback: this
// hands its result back to the app and closes it.
WebBrowser.maybeCompleteAuthSession()
void SplashScreen.preventAutoHideAsync()
applyAppearance()

/** One family, so `fontWeight` and `fontStyle` pick the face as they do with the system font. */
const FONTS = [
  {
    fontFamily: sansFont,
    fontDefinitions: [
      { path: require('@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf'), weight: 400 },
      { path: require('@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf'), weight: 400, style: 'italic' as const },
      { path: require('@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf'), weight: 500 },
      { path: require('@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf'), weight: 600 },
    ],
  },
]

export default function RootLayout() {
  const dark = useColorScheme() === 'dark'
  const c = useColors()
  const base = dark ? DarkTheme : DefaultTheme
  const theme = { ...base, colors: { ...base.colors, background: c.background, card: c.background, text: c.foreground, border: c.border } }
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60 * 1000, retry: 2, refetchOnWindowFocus: false } } }),
  )

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* Keyboard position on every frame, on the UI thread: inputs move with it (5.1). */}
      <KeyboardProvider>
        <ThemeProvider value={theme}>
          {clerkPublishableKey ? (
            <ClerkProvider publishableKey={clerkPublishableKey} tokenCache={tokenCache}>
              <QueryClientProvider client={queryClient}>
                <AccountCache />
                <PurchasesProvider>
                  <RootStack />
                </PurchasesProvider>
              </QueryClientProvider>
            </ClerkProvider>
          ) : (
            <ClerkSetupRequired />
          )}
          <SheetHost />
          <StatusBar style="auto" />
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}

/** Signed in: the app. Signed out: sign-in. The splash screen stays up until Clerk knows which and the font is in. */
function RootStack() {
  const { isLoaded } = useAuth()
  // It comes with the app, so it's quick; if it fails, the system font stands in.
  const [fontsLoaded, fontError] = useFonts(FONTS)
  const ready = isLoaded && (fontsLoaded || !!fontError)
  // Clerk can't be reached (offline, or it's down): say so instead of the splash screen forever. It goes away if Clerk answers after all.
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (ready) return
    const timer = setTimeout(() => setLate(true), LATE_MS)
    return () => clearTimeout(timer)
  }, [ready])

  useEffect(() => {
    if (ready || late) void SplashScreen.hideAsync()
  }, [ready, late])

  // Until Clerk knows, guarding would bounce a deep link (say /settings) to sign-in and
  // then home. Render nothing; the splash screen covers it.
  return ready ? <Screens /> : late ? <CantConnect /> : null
}

/** How long the splash screen waits for Clerk. */
const LATE_MS = 10_000

function CantConnect() {
  const c = useColors()
  return (
    <View style={[styles.setup, { backgroundColor: c.background }]}>
      <Text style={[styles.setupTitle, styles.centered, { color: c.foreground }]}>Couldn't connect</Text>
      <Text style={[styles.setupBody, styles.centered, { color: c.fgMuted }]}>Check your connection, then try again.</Text>
      <Button label="Try again" onPress={() => void reloadAppAsync()} />
    </View>
  )
}

function Screens() {
  const { isSignedIn, userId } = useAuth()
  const c = useColors()
  // Before the first screen draws: it starts from what this account last saw.
  const queryClient = useQueryClient()
  useState(() => userId && restoreQueries(queryClient, userId))

  // Screens over the drawer: the system's own bar, with just an arrow back.
  const pushed = {
    headerShown: true,
    headerBackButtonDisplayMode: 'minimal',
    headerShadowVisible: false,
    headerStyle: { backgroundColor: c.background },
    headerTintColor: c.foreground,
    headerTitleStyle: { fontFamily: sansFont, fontSize: 17, fontWeight: '600' },
  } as const
  const sheet = { ...pushed, presentation: 'modal' } as const

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.background } }}>
      <Stack.Protected guard={!!isSignedIn}>
        <Stack.Screen name="(app)" />
        <Stack.Screen name="tasks/[id]/changes" options={{ ...pushed, title: 'Changes' }} />
        <Stack.Screen name="tasks/[id]/diff" options={{ ...pushed, title: '' }} />
        <Stack.Screen name="tasks/[id]/files" options={{ ...pushed, title: 'Files' }} />
        <Stack.Screen name="tasks/[id]/file" options={{ ...pushed, title: '' }} />
        {/* These fill the screen and take swipes themselves: back is the arrow only. */}
        <Stack.Screen name="tasks/[id]/terminal" options={{ ...pushed, title: 'Terminal', gestureEnabled: false }} />
        <Stack.Screen name="tasks/[id]/browser" options={{ ...pushed, title: 'Browser', gestureEnabled: false }} />
        <Stack.Screen name="tasks/[id]/desktop" options={{ ...pushed, title: 'Desktop', gestureEnabled: false }} />
        <Stack.Screen name="environment/[id]" options={{ ...pushed, title: '' }} />
        <Stack.Screen name="connector" options={{ ...pushed, title: '' }} />
        <Stack.Screen name="github" options={{ ...pushed, title: 'GitHub' }} />
        <Stack.Screen name="defaults" options={{ ...pushed, title: 'New tasks' }} />
        {/* The drawer's own pages, opened from Settings: they go back to it. */}
        <Stack.Screen name="settings/agents" options={{ ...pushed, title: 'Agents' }} />
        <Stack.Screen name="settings/sandboxes" options={{ ...pushed, title: 'Sandboxes' }} />
        <Stack.Screen name="settings/environments" options={{ ...pushed, title: 'Environments' }} />
        <Stack.Screen name="settings/appearance" options={{ ...pushed, title: 'Appearance' }} />
        <Stack.Screen name="connect" options={{ ...sheet, title: '' }} />
        <Stack.Screen name="reveal" options={{ ...sheet, title: '' }} />
        <Stack.Screen name="text" options={{ ...sheet, title: '' }} />
        <Stack.Screen name="new-repo" options={{ ...sheet, title: 'New repository' }} />
        <Stack.Screen name="plan" options={{ ...sheet, title: '' }} />
        <Stack.Screen name="feedback" options={{ ...sheet, title: '' }} />
        <Stack.Screen name="onboarding" options={{ presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="image" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
        <Stack.Screen name="usage" options={bottomSheet} />
        <Stack.Screen name="picker" options={bottomSheet} />
        <Stack.Screen name="actions" options={bottomSheet} />
      </Stack.Protected>
      <Stack.Protected guard={!isSignedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Screen name="sso-callback" />
      <Stack.Screen name="github-callback" />
    </Stack>
  )
}

/** Another user (or none): drop everything kept for the last one, as web does. While signed in, keep the lists for next time. */
function AccountCache() {
  const { isLoaded, userId } = useAuth()
  const queryClient = useQueryClient()
  const last = useRef<string | null | undefined>(undefined)

  useLayoutEffect(() => {
    if (!isLoaded) return
    const current = userId ?? null
    if (last.current !== undefined && last.current !== current) {
      queryClient.clear()
      clearPrefs()
      forgetQueries()
    }
    // Also when a session ended while the app was closed.
    if (last.current !== current && (last.current || !current)) void leavePush()
    last.current = current
    return current ? keepQueries(queryClient, current) : undefined
  }, [isLoaded, userId, queryClient])

  return null
}

function ClerkSetupRequired() {
  const c = useColors()
  useEffect(() => {
    void SplashScreen.hideAsync()
  }, [])
  return (
    <View style={[styles.setup, { backgroundColor: c.background }]}>
      <Text style={[styles.setupTitle, { color: c.foreground }]}>Clerk setup required</Text>
      <Text style={[styles.setupBody, { color: c.fgMuted }]}>
        Add your Clerk publishable key to mobile/.env (see mobile/.env.example) and restart the dev server.
      </Text>
      <Text style={[styles.setupCode, { color: c.foreground, backgroundColor: c.wash }]}>
        EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_xxxxx
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  setup: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  centered: { textAlign: 'center' },
  setupTitle: { fontSize: 17, fontWeight: '600' },
  setupBody: { fontSize: 14, lineHeight: 20 },
  setupCode: { fontFamily: 'monospace', fontSize: 12.5, padding: 12, borderRadius: 10, overflow: 'hidden' },
})
