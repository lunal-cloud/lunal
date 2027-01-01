import { type ReactNode, useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { HeaderButton } from '@/components/AppHeader'
import Icon from '@/components/Icon'
import { Text } from '@/components/Text'
import { useColors } from '@/lib/theme'

/** Every page there can be, before sign-in and after: one bar fills across them all. */
export const INTRO_PAGES = ['welcome', 'goals', 'handoff', 'review'] as const
export const SETUP_PAGES = ['heard', 'github', 'agent', 'sandbox', 'environment', 'notify', 'star', 'plan'] as const
export type IntroPage = (typeof INTRO_PAGES)[number]
export type SetupPage = (typeof SETUP_PAGES)[number]
const PAGES: readonly string[] = [...INTRO_PAGES, ...SETUP_PAGES]

/** What stays put while onboarding's pages change: back, the bar and close on top, the buttons at the bottom. */
export default function Frame({
  page,
  onBack,
  onClose,
  actions,
  children,
}: {
  page: IntroPage | SetupPage
  onBack?: () => void
  onClose?: () => void
  /** One or two buttons; the second one's room is kept, so the first never moves. */
  actions: ReactNode
  children: ReactNode
}) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.screen, { backgroundColor: c.background, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 12) }]}>
      <View style={styles.top}>
        <View style={styles.side}>
          {onBack && (
            <HeaderButton label="Back" onPress={onBack}>
              <Icon ios="chevron.left" md="arrow_back" size={18} color={c.foreground} />
            </HeaderButton>
          )}
        </View>
        <Progress at={PAGES.indexOf(page) + 1} />
        <View style={styles.side}>
          {onClose && (
            <HeaderButton label="Close" onPress={onClose}>
              <Icon ios="xmark" md="close" size={16} color={c.fgMuted} />
            </HeaderButton>
          )}
        </View>
      </View>
      <View style={styles.fill}>{children}</View>
      <View style={styles.actions}>{actions}</View>
    </View>
  )
}

function Progress({ at }: { at: number }) {
  const c = useColors()
  const still = useReducedMotion()
  const share = at / PAGES.length
  const filled = useSharedValue(share)
  useEffect(() => {
    filled.value = still ? share : withTiming(share, { duration: 320, easing: Easing.bezier(0.22, 1, 0.36, 1) })
  }, [filled, share, still])
  const bar = useAnimatedStyle(() => ({ width: `${filled.value * 100}%` }))
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Setup"
      accessibilityValue={{ min: 0, max: PAGES.length, now: at }}
      style={[styles.track, { backgroundColor: c.washStrong }]}
    >
      <Animated.View style={[styles.bar, { backgroundColor: c.foreground }, bar]} />
    </View>
  )
}

/** A page's title and the line under it, centered. */
export function Titles({ title, line }: { title: string; line?: string }) {
  const c = useColors()
  return (
    <View style={styles.titles}>
      <Text accessibilityRole="header" style={[styles.title, { color: c.foreground }]}>
        {title}
      </Text>
      {line ? <Text style={[styles.line, { color: c.fgMuted }]}>{line}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  top: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6 },
  side: { width: 44, height: 44 },
  track: { width: 132, height: 4, borderRadius: 2, overflow: 'hidden' },
  bar: { height: 4, borderRadius: 2 },
  actions: {
    width: '100%',
    maxWidth: 480,
    minHeight: 104,
    alignSelf: 'center',
    justifyContent: 'flex-start',
    gap: 6,
    paddingHorizontal: 24,
    paddingTop: 10,
  },
  titles: { gap: 8, alignItems: 'center', paddingHorizontal: 8 },
  title: { fontSize: 26, lineHeight: 32, fontWeight: '600', letterSpacing: -0.6, textAlign: 'center' },
  line: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
})
