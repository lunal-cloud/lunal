import { useAuth } from '@clerk/expo'
import { router } from 'expo-router'
import { Drawer } from 'expo-router/drawer'
import { lazy, Suspense, useEffect } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import AppHeader from '@/components/AppHeader'
import Button from '@/components/Button'
import Loader from '@/components/Loader'
import Sidebar from '@/components/Sidebar'
import { Text } from '@/components/Text'
import { useGetMe } from '@/hooks/useMe'
import { isOnboardingDismissed } from '@/hooks/useOnboarding'
import { setAuthNotice } from '@/lib/authNotice'
import { PUSH } from '@/lib/push'
import { useColors } from '@/lib/theme'

// Only where there are notifications: Expo Go can't load it.
const PushNotifications = lazy(() => import('@/components/PushNotifications'))

/** Signed in with Clerk, and core knows the account: as web's ProtectedRoute. */
export default function AppLayout() {
  const { data: me, isLoading, isError, error, refetch, isRefetching } = useGetMe()
  const { signOut } = useAuth()
  const c = useColors()
  const { width } = useWindowDimensions()
  const rejected = !isLoading && !isError && me === null

  // Core refused a valid Clerk session (blocked or unverified account): end it,
  // so sign-in doesn't bounce straight back here.
  useEffect(() => {
    if (!rejected) return
    setAuthNotice("Your account can't access this app.")
    void signOut()
  }, [rejected, signOut])

  // A new account sets up first, once: closed, it's up to them (New task still says what's missing).
  const setUp = !!me && !me.onboardedAt && !isOnboardingDismissed(me.id)
  useEffect(() => {
    if (setUp) router.push('/onboarding')
  }, [setUp])

  if (isLoading || rejected) return <Loader message="Signing you in…" />

  // Core unreachable or erroring: keep the session and let them retry. With what was here last time, carry on with that.
  if (isError && !me) {
    return (
      <View style={[styles.center, { backgroundColor: c.background }]}>
        <Text style={[styles.title, { color: c.foreground }]}>Couldn't reach the server</Text>
        <Text style={[styles.body, { color: c.fgMuted }]}>{error.message || 'Check your connection, then try again.'}</Text>
        <View style={styles.actions}>
          <Button label="Try again" loading={isRefetching} onPress={() => void refetch()} />
          <Button label="Sign out" variant="ghost" onPress={() => void signOut()} />
        </View>
      </View>
    )
  }

  // The sidebar is a drawer from the left, as web's on a phone: at most 300px or 85% of
  // the screen, over a scrim; a swipe from the left edge opens it and one back shuts it.
  return (
    <>
      {PUSH ? (
        <Suspense>
          <PushNotifications />
        </Suspense>
      ) : null}
      <Drawer
        drawerContent={(props) => <Sidebar {...props} />}
        screenOptions={{
          header: ({ options }) => <AppHeader title={options.title} />,
          drawerType: 'front',
          drawerStyle: { width: Math.min(300, width * 0.85), backgroundColor: c.sidebar },
          overlayColor: c.scrim,
          swipeEdgeWidth: 40,
          sceneStyle: { backgroundColor: c.background },
        }}
      >
        <Drawer.Screen name="index" options={{ title: 'New task', header: () => <AppHeader /> }} />
        <Drawer.Screen name="tasks/[id]" options={{ title: 'Task' }} />
        <Drawer.Screen name="search" options={{ title: 'Search' }} />
        <Drawer.Screen name="environments" options={{ title: 'Environments' }} />
        <Drawer.Screen name="agents" options={{ title: 'Agents' }} />
        <Drawer.Screen name="sandboxes" options={{ title: 'Sandboxes' }} />
        <Drawer.Screen name="settings" options={{ title: 'Settings' }} />
      </Drawer>
    </>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  title: { fontSize: 17, fontWeight: '600' },
  body: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  actions: { marginTop: 12, alignSelf: 'stretch', gap: 8 },
})
