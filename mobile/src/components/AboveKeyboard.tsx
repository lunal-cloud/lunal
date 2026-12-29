import { createContext, type ReactNode, use } from 'react'
import { type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native'
import { useKeyboardState, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Animated, { type SharedValue, useAnimatedStyle, useDerivedValue } from 'react-native-reanimated'

/** With `slide`: how far it's moved up now, and how far once the keyboard is up (0 once it's down). */
const LiftContext = createContext<{ lift: SharedValue<number>; lifted: number } | null>(null)

/** From inside a sliding AboveKeyboard: how much of its top is out of sight. */
export const useLift = () => use(LiftContext)!

/**
 * A screen that ends above the keyboard, moving with it frame by frame on the UI
 * thread. It has to reach the bottom of the window: then the keyboard's height is
 * all there is to know. (The library's KeyboardAvoidingView measures where it is
 * on the screen instead, and got it wrong under our headers.)
 */
export default function AboveKeyboard({
  rest = 0,
  gap = 0,
  slide = false,
  style,
  children,
}: {
  /** The room its content already leaves at the bottom, for the home indicator. */
  rest?: number
  /** Left between its content and the keyboard. */
  gap?: number
  /**
   * Moves up as one piece, its top going out of sight, and is never laid out again: for a long
   * list, which would jump as it's made shorter. What has to stay in sight reads `useLift`.
   */
  slide?: boolean
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  // Negative while the keyboard is up.
  const { height } = useReanimatedKeyboardAnimation()
  const lift = useDerivedValue(() => Math.max(0, Math.abs(height.value) + gap - rest), [gap, rest])
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0))
  const lifted = keyboard ? Math.max(0, keyboard + gap - rest) : 0
  const moved = useAnimatedStyle(() => (slide ? { transform: [{ translateY: -lift.value }] } : { paddingBottom: lift.value }), [slide])

  const content = <Animated.View style={[styles.fill, style, moved]}>{children}</Animated.View>
  if (!slide) return content
  return (
    <LiftContext value={{ lift, lifted }}>
      <View style={styles.clip}>{content}</View>
    </LiftContext>
  )
}

/**
 * For a message in the middle of a screen that stays put, a search field over it: the middle of
 * what the keyboard leaves. Moved, not laid out again, which stretches its text on the way.
 */
export function Centered({ children }: { children: ReactNode }) {
  const { height } = useReanimatedKeyboardAnimation()
  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: -Math.abs(height.value) / 2 }] }))
  return <Animated.View style={[styles.fill, moved]}>{children}</Animated.View>
}

const styles = StyleSheet.create({ fill: { flex: 1 }, clip: { flex: 1, overflow: 'hidden' } })
