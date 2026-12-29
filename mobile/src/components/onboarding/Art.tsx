import { Image } from 'expo-image'
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated'
import { GitHubIcon } from '@/components/BrandIcons'
import Icon from '@/components/Icon'
import Logo from '@/components/Logo'
import { BouncingDots } from '@/components/Motion'
import { Titles } from '@/components/onboarding/Frame'
import Phone, { LockScreen, ON_WALLPAPER, StatusBar, Wallpaper } from '@/components/onboarding/Phone'
import { Text } from '@/components/Text'
import { GOALS, type Goal } from '@/lib/goals'
import { monoFont, useColors, useIsDark } from '@/lib/theme'

/*
 * Onboarding's pictures: the app's own pieces, drawn live, so they follow the
 * theme. Each plays once, when its page is first in view (`on`). None of it can
 * be pressed or is read out: the page's words say the same.
 */

const EASE = Easing.bezier(0.22, 1, 0.36, 1)

/** The most room a picture takes; with less, all of it gets smaller. */
const WIDTH = 344
const HEIGHT = 372

/** A page that's a picture over its title and line. */
export function Pictured({ title, line, children }: { title: string; line: string; children: (height: number) => ReactNode }) {
  return (
    <>
      <ArtBox>{children}</ArtBox>
      <View style={styles.words}>
        <Titles title={title} line={line} />
      </View>
    </>
  )
}

/** `children` get the height there is, for a picture that fills it. */
function ArtBox({ children }: { children: (height: number) => ReactNode }) {
  const [room, setRoom] = useState<{ scale: number; height: number } | null>(null)
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.box}
      onLayout={({ nativeEvent: { layout } }) => {
        const scale = Math.min(1, layout.width / WIDTH, layout.height / HEIGHT)
        setRoom({ scale, height: layout.height / scale })
      }}
    >
      {room && <View style={[styles.art, { height: room.height, transform: [{ scale: room.scale }] }]}>{children(room.height)}</View>}
    </View>
  )
}

/** Fades and rises into place `delay` ms after its page comes into view, and stays. */
export function Rise({
  on,
  delay = 0,
  from = 14,
  style,
  children,
}: {
  on: boolean
  delay?: number
  from?: number
  style?: object
  children: ReactNode
}) {
  const still = useReducedMotion()
  const shown = useSharedValue(0)
  useEffect(() => {
    if (on) shown.value = still ? 1 : withDelay(delay, withTiming(1, { duration: 420, easing: EASE }))
  }, [on, delay, still, shown])
  const animated = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: (1 - shown.value) * from }] }))
  return <Animated.View style={[style, animated]}>{children}</Animated.View>
}

/** True `ms` after `on`, and from then on. */
function useAfter(on: boolean, ms: number) {
  const still = useReducedMotion()
  const [passed, setPassed] = useState(false)
  useEffect(() => {
    if (!on || passed) return
    const timer = setTimeout(() => setPassed(true), still ? 0 : ms)
    return () => clearTimeout(timer)
  }, [on, passed, ms, still])
  return passed
}

/** `onDark`: over something dark in either mode. */
export function Sticker({ width, onDark }: { width: number; onDark?: boolean }) {
  const isDark = useIsDark()
  const dark = onDark || isDark
  return (
    <Image
      source={dark ? require('@/assets/images/logo-sticker-dark.webp') : require('@/assets/images/logo-sticker.webp')}
      style={{ width, aspectRatio: 336 / 340 }}
    />
  )
}

/** A raised tile with an agent's or a provider's mark. */
function MarkTile({ id, size = 46 }: { id: string; size?: number }) {
  const c = useColors()
  return (
    <View
      style={[styles.markTile, { width: size, height: size, borderRadius: size * 0.26, backgroundColor: c.surface, borderColor: c.border }]}
    >
      <Logo id={id} size={size * 0.5} />
    </View>
  )
}

// ---- Welcome: the logo, with the agents it runs going round it

const RINGS = [
  { radius: 98, ids: ['claude-code', 'codex', 'gemini', 'cursor'], turn: 1 },
  { radius: 150, ids: ['opencode', 'copilot', 'qwen', 'goose', 'kimi'], turn: -1 },
]

export function WelcomeArt({ on }: { on: boolean }) {
  const c = useColors()
  const still = useReducedMotion()
  const angle = useSharedValue(0)
  useEffect(() => {
    if (!on || still) return
    // From where it is, so coming back to the page doesn't make it jump.
    const from = angle.value % (2 * Math.PI)
    angle.value = from
    angle.value = withRepeat(withTiming(from + 2 * Math.PI, { duration: 70_000, easing: Easing.linear }), -1)
    return () => cancelAnimation(angle)
  }, [on, still, angle])
  return (
    <View style={styles.center}>
      {RINGS.map(({ radius }) => (
        <View
          key={radius}
          style={[styles.ring, { width: radius * 2, height: radius * 2, borderRadius: radius, borderColor: c.borderStrong }]}
        />
      ))}
      {RINGS.map(({ radius, ids, turn }) =>
        ids.map((id, i) => (
          <Orbiting
            key={id}
            id={id}
            radius={radius}
            start={(i / ids.length) * 2 * Math.PI + (turn < 0 ? 0.4 : 0.8)}
            turn={turn}
            angle={angle}
          />
        )),
      )}
      <Rise on={on} from={8}>
        <Sticker width={118} />
      </Rise>
    </View>
  )
}

function Orbiting({
  id,
  radius,
  start,
  turn,
  angle,
}: {
  id: string
  radius: number
  start: number
  turn: number
  angle: SharedValue<number>
}) {
  const place = useAnimatedStyle(() => {
    const at = start + turn * angle.value
    return { transform: [{ translateX: Math.cos(at) * radius }, { translateY: Math.sin(at) * radius }] }
  })
  return (
    <Animated.View style={[styles.orbiting, place]}>
      <MarkTile id={id} size={42} />
    </Animated.View>
  )
}

// ---- Handing a task off: New task on a phone. It's typed, sent, and picked up

const LETTER_MS = 26

export function HandoffArt({ on, goal, height }: { on: boolean; goal: Goal; height: number }) {
  const c = useColors()
  const still = useReducedMotion()
  const [count, setCount] = useState(0)
  const length = goal.prompt.length
  const letters = still ? length : count
  const started = useAfter(on, 650)
  const typing = started && letters < length
  useEffect(() => {
    if (!typing) return
    const timer = setInterval(() => setCount((n) => Math.min(n + 1, length)), LETTER_MS)
    return () => clearInterval(timer)
  }, [typing, length])
  const typed = started && letters >= length
  const sent = useAfter(typed, 550)

  const press = useSharedValue(1)
  // New task's logo and greeting, which make way for the thread.
  const empty = useSharedValue(1)
  useEffect(() => {
    if (!sent) return
    empty.value = still ? 0 : withTiming(0, { duration: 200 })
    if (!still) press.value = withSequence(withTiming(0.84, { duration: 110 }), withTiming(1, { duration: 220, easing: EASE }))
  }, [sent, still, press, empty])
  const pressed = useAnimatedStyle(() => ({ transform: [{ scale: press.value }] }))
  const greeting = useAnimatedStyle(() => ({ opacity: empty.value, transform: [{ scale: 0.94 + empty.value * 0.06 }] }))

  const changed = (kind: '+' | '-') => goal.diff.filter((line) => line[0] === kind).length
  const text = sent ? '' : goal.prompt.slice(0, letters)

  return (
    <View style={styles.standing}>
      <Phone height={height - 14} end="bottom">
        <View style={styles.app}>
          <View style={styles.talk}>
            <Animated.View style={[styles.greeting, greeting]}>
              <Sticker width={84} />
              <Text maxFontSizeMultiplier={1} style={[styles.greetingText, { color: c.fgMuted }]}>
                What should we ship today?
              </Text>
            </Animated.View>
            <Rise on={sent} from={110} style={[styles.bubble, { backgroundColor: c.brandSoft, borderColor: c.brandEdge }]}>
              <Text maxFontSizeMultiplier={1} style={[styles.said, { color: c.foreground }]}>
                {goal.prompt}
              </Text>
            </Rise>
            <View style={styles.steps}>
              <Step on={sent} delay={700} ios="cloud" md="cloud" text="Started a cloud machine" />
              <Step on={sent} delay={1200} ios="arrow.down.circle" md="download" text="Cloned acme/storefront" />
              <Step
                on={sent}
                delay={1800}
                ios="pencil"
                md="edit"
                text="Edited"
                file={goal.file.split('/').pop()}
                plus={changed('+')}
                minus={changed('-')}
              />
              <Rise on={sent} delay={2300} from={6} style={styles.working}>
                <BouncingDots />
              </Rise>
            </View>
          </View>
          <View
            style={[styles.composer, { backgroundColor: c.surface, borderColor: typing || (typed && !sent) ? c.borderStrong : c.border }]}
          >
            <Text maxFontSizeMultiplier={1} style={[styles.prompt, { color: text ? c.foreground : c.fgFaint }]}>
              {text || (sent ? 'Ask for a follow-up…' : started ? '' : 'Describe a change, a bug or a question…')}
              {started && !sent && <Text style={{ color: c.accent }}>|</Text>}
            </Text>
            <View style={styles.composerRow}>
              <Icon ios="plus" md="add" size={15} color={c.fgMuted} />
              <View style={styles.chip}>
                <Logo id="claude-code" size={12} />
                <Text maxFontSizeMultiplier={1} style={[styles.chipText, { color: c.fgMuted }]}>
                  Claude Code
                </Text>
                <Icon ios="chevron.down" md="expand_more" size={8} color={c.fgFaint} />
              </View>
              <View style={styles.fill} />
              <Animated.View style={[styles.send, { backgroundColor: c.foreground, opacity: text ? 1 : 0.3 }, pressed]}>
                <Icon ios="arrow.up" md="arrow_upward" size={14} color={c.background} />
              </Animated.View>
            </View>
          </View>
          <View style={styles.under}>
            <Icon ios="arrow.triangle.branch" md="account_tree" size={10} color={c.fgSubtle} />
            <Text maxFontSizeMultiplier={1} style={[styles.branch, { color: c.fgMuted }]}>
              main
            </Text>
            <View style={styles.fill} />
            <Text maxFontSizeMultiplier={1} style={[styles.chipText, { color: c.fgMuted }]}>
              Full access
            </Text>
          </View>
          <View style={[styles.home, { backgroundColor: c.foreground }]} />
        </View>
      </Phone>
    </View>
  )
}

/** One thing the agent did, as a thread lists it. */
function Step({
  on,
  delay,
  ios,
  md,
  text,
  file,
  plus,
  minus,
}: Pick<ComponentProps<typeof Icon>, 'ios' | 'md'> & {
  on: boolean
  delay: number
  text: string
  file?: string
  plus?: number
  minus?: number
}) {
  const c = useColors()
  return (
    <Rise on={on} delay={delay} from={8} style={styles.step}>
      <Icon ios={ios} md={md} size={13} color={c.fgSubtle} />
      <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.stepText, { color: c.fgMuted }]}>
        {text}
      </Text>
      {file ? (
        <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.stepFile, { color: c.foreground, backgroundColor: c.wash }]}>
          {file}
        </Text>
      ) : null}
      {plus ? (
        <Text maxFontSizeMultiplier={1} style={[styles.stepCount, { color: c.success }]}>
          +{plus}
        </Text>
      ) : null}
      {minus ? (
        <Text maxFontSizeMultiplier={1} style={[styles.stepCount, { color: c.danger }]}>
          −{minus}
        </Text>
      ) : null}
    </Rise>
  )
}

// ---- Notifications: a locked phone that hears about it

const NOTICE = 60
const NOTICE_STEP = NOTICE + 7

export function AwayArt({ goal, height }: { goal: Goal; height: number }) {
  const still = useReducedMotion()
  const [first, second] = GOALS.filter((item) => item.id !== goal.id)
  // In the order they come in: each lands on top and moves the ones before it down.
  const come = [
    { title: 'OpenCode finished', line: second?.thread ?? '', when: '9m ago' },
    { title: 'Codex finished', line: first?.thread ?? '', when: '4m ago' },
    { title: 'Claude Code finished', line: goal.thread, when: 'now' },
  ]
  const landed = useSharedValue(0)
  useEffect(() => {
    const land = (n: number, delay: number) => withDelay(delay, withTiming(n, { duration: 520, easing: EASE }))
    landed.value = still ? come.length : withSequence(land(1, 450), land(2, 500), land(3, 700))
  }, [still, landed, come.length])
  return (
    <View style={styles.hanging}>
      <Phone height={height - 6} end="top">
        <LockScreen>
          <View style={styles.notices}>
            {come.map((notice, i) => (
              <Landing key={notice.title} index={i} landed={landed}>
                <Notice {...notice} />
              </Landing>
            ))}
          </View>
        </LockScreen>
      </Phone>
    </View>
  )
}

/** The `index`th to come in: drops to the top, then goes down a place for each one after it. */
function Landing({ index, landed, children }: { index: number; landed: SharedValue<number>; children: ReactNode }) {
  const place = useAnimatedStyle(() => {
    const since = landed.value - index
    const shown = Math.min(1, Math.max(0, since))
    const down = Math.max(0, since - 1) * NOTICE_STEP
    return { opacity: shown, transform: [{ translateY: down - (1 - shown) * 34 }, { scale: 0.92 + shown * 0.08 }] }
  })
  return <Animated.View style={[styles.landing, place]}>{children}</Animated.View>
}

/** A notification, as it looks on a wallpaper. */
function Notice({ title, line, when }: { title: string; line: string; when: string }) {
  const { text, muted, glass, edge } = ON_WALLPAPER
  return (
    <View style={[styles.notice, { backgroundColor: glass, borderColor: edge }]}>
      <Image source={require('@/assets/images/icon.png')} style={[styles.appIcon, { borderColor: edge }]} />
      <View style={styles.noticeText}>
        <View style={styles.noticeTop}>
          <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.noticeTitle, { color: text }]}>
            {title}
          </Text>
          <Text maxFontSizeMultiplier={1} style={[styles.when, { color: muted }]}>
            {when}
          </Text>
        </View>
        <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.small, { color: muted }]}>
          {line}
        </Text>
      </View>
    </View>
  )
}

// ---- Review: the change on a phone, then its pull request

/** The lines before the ones shown. */
const UNCHANGED = 3

export function ReviewArt({ on, goal, height }: { on: boolean; goal: Goal; height: number }) {
  const c = useColors()
  const still = useReducedMotion()
  const landed = 300 + goal.diff.length * 90
  const opened = useAfter(on, landed + 1500)
  const press = useSharedValue(1)
  const swap = useSharedValue(0)
  useEffect(() => {
    if (!opened) return
    swap.value = still ? 1 : withDelay(140, withTiming(1, { duration: 380, easing: EASE }))
    if (!still) press.value = withSequence(withTiming(0.95, { duration: 110 }), withTiming(1, { duration: 220, easing: EASE }))
  }, [opened, still, press, swap])
  const asking = useAnimatedStyle(() => ({ opacity: 1 - swap.value, transform: [{ scale: press.value }] }))
  const done = useAnimatedStyle(() => ({ opacity: swap.value, transform: [{ translateY: (1 - swap.value) * 12 }] }))

  const count = (kind: '+' | '-') => goal.diff.filter((line) => line[0] === kind).length
  const edited = goal.diff.some((line) => line[0] !== '+')
  const from = edited ? UNCHANGED : 0
  // A line's number: in the file as it was for a removed one, as it is now for the rest.
  const numberOf = (at: number) => {
    const other = goal.diff[at]![0] === '-' ? '+' : '-'
    return from + goal.diff.slice(0, at + 1).filter((line) => line[0] !== other).length
  }
  return (
    <View style={styles.hanging}>
      <Phone height={height - 6} end="top">
        <StatusBar time color={c.foreground} />
        <View style={styles.bar}>
          <View style={[styles.round, { borderColor: c.border }]}>
            <Icon ios="chevron.left" md="arrow_back" size={13} color={c.foreground} />
          </View>
          <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.barTitle, { color: c.foreground }]}>
            {goal.file.split('/').pop()}
          </Text>
          <View style={[styles.round, { borderColor: c.border }]}>
            <Icon ios="doc.text" md="description" size={13} color={c.foreground} />
          </View>
        </View>
        <View style={styles.file}>
          <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.path, { color: c.fgSubtle }]}>
            {goal.file}
          </Text>
          <Text maxFontSizeMultiplier={1} style={[styles.count, { color: c.success }]}>
            +{count('+')}
          </Text>
          {count('-') > 0 && (
            <Text maxFontSizeMultiplier={1} style={[styles.count, { color: c.danger }]}>
              −{count('-')}
            </Text>
          )}
        </View>
        {edited && (
          <View style={[styles.unchanged, { backgroundColor: c.wash }]}>
            <Text maxFontSizeMultiplier={1} style={[styles.unchangedText, { color: c.fgSubtle }]}>
              {UNCHANGED} unchanged lines
            </Text>
          </View>
        )}
        {goal.diff.map(([kind, code], i) => {
          const tint = kind === '+' ? c.success : kind === '-' ? c.danger : c.fgFaint
          return (
            <Rise
              key={i}
              on={on}
              delay={300 + i * 90}
              from={6}
              style={[styles.codeLine, { backgroundColor: kind === '+' ? c.successSoft : kind === '-' ? c.dangerSoft : 'transparent' }]}
            >
              <Text maxFontSizeMultiplier={1} style={[styles.codeText, styles.lineNumber, { color: tint }]}>
                {numberOf(i)}
              </Text>
              <Text maxFontSizeMultiplier={1} style={[styles.codeText, styles.sign, { color: tint }]}>
                {kind === '-' ? '−' : kind}
              </Text>
              <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.codeText, styles.fill, { color: c.text }]}>
                {code}
              </Text>
            </Rise>
          )
        })}
      </Phone>
      <Rise on={on} delay={landed + 300} from={22} style={styles.over}>
        <Animated.View style={[styles.pull, styles.ask, { backgroundColor: c.foreground }, asking]}>
          <Icon ios="arrow.triangle.pull" md="call_merge" size={13} color={c.background} />
          <Text maxFontSizeMultiplier={1} style={[styles.askText, { color: c.background }]}>
            Open pull request
          </Text>
        </Animated.View>
        <Animated.View style={[styles.pull, styles.opened, { backgroundColor: c.surface, borderColor: c.border }, done]}>
          <View style={[styles.pullTile, { backgroundColor: c.successSoft }]}>
            <Icon ios="arrow.triangle.pull" md="call_merge" size={15} color={c.success} />
          </View>
          <View style={styles.pullWords}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.pullText, { color: c.foreground }]}>
              {goal.thread}
            </Text>
            <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.pullNote, { color: c.fgMuted }]}>
              Pull request opened
            </Text>
          </View>
          <Icon ios="checkmark.circle.fill" md="check_circle" size={18} color={c.success} />
        </Animated.View>
      </Rise>
    </View>
  )
}

// ---- The star: the repo's page on a phone, with stars in front of it

/** GitHub's own star color, as the marks keep theirs. */
const GOLD = '#e3b341'
const ON_GOLD = '#1a1a1a'

/** From the middle of the phone's top edge. */
const STARS = [
  { x: -150, y: 96, size: 34, turn: -14 },
  { x: -118, y: 164, size: 20, turn: 10 },
  { x: -92, y: 74, size: 17, turn: 8 },
  { x: 104, y: 70, size: 20, turn: -8 },
  { x: 152, y: 128, size: 40, turn: 14 },
  { x: 112, y: 190, size: 18, turn: -10 },
]

export function StarArt({ repo, starred, height }: { repo: string; starred: boolean; height: number }) {
  const c = useColors()
  const still = useReducedMotion()
  const [owner, name] = repo.split('/')
  const time = useSharedValue(0)
  const jump = useSharedValue(0)
  useEffect(() => {
    if (still) return
    time.value = withRepeat(withTiming(2 * Math.PI, { duration: 4200, easing: Easing.linear }), -1)
    return () => cancelAnimation(time)
  }, [still, time])
  useEffect(() => {
    if (starred && !still)
      jump.value = withSequence(withTiming(1, { duration: 180, easing: EASE }), withTiming(0, { duration: 520, easing: EASE }))
  }, [starred, still, jump])
  const pressed = useAnimatedStyle(() => ({ transform: [{ scale: 1 + jump.value * 0.05 }] }))
  return (
    <View style={styles.hanging}>
      <Phone height={height - 6} end="top">
        {/* Shorter where there's less room, so the button under it stays in sight. */}
        <View style={[styles.hero, { height: Math.min(236, Math.max(168, height - 250)) }]}>
          <Wallpaper />
          <StatusBar time color={ON_WALLPAPER.text} />
          <Rise on from={18}>
            <Sticker onDark width={Math.min(150, Math.max(104, height - 330))} />
          </Rise>
        </View>
        <View style={styles.repo}>
          <View style={styles.repoTop}>
            <GitHubIcon size={20} color={c.foreground} />
            <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.repoName, { color: c.fgMuted }]}>
              {owner} / <Text style={[styles.repoOwn, { color: c.foreground }]}>{name}</Text>
            </Text>
          </View>
          <Text maxFontSizeMultiplier={1} style={[styles.about, { color: c.fgMuted }]}>
            Run your coding agents in the cloud.
          </Text>
          <Animated.View
            style={[
              styles.starButton,
              starred ? { backgroundColor: GOLD, borderColor: GOLD } : { backgroundColor: c.wash, borderColor: c.border },
              pressed,
            ]}
          >
            <Icon ios={starred ? 'star.fill' : 'star'} md="star" size={15} color={starred ? ON_GOLD : c.foreground} />
            <Text maxFontSizeMultiplier={1} style={[styles.pullText, { color: starred ? ON_GOLD : c.foreground }]}>
              {starred ? 'Thank you!' : 'Star'}
            </Text>
          </Animated.View>
        </View>
      </Phone>
      <View style={styles.sky}>
        {STARS.map((star, i) => (
          <TwinklingStar key={i} index={i} {...star} time={time} jump={jump} />
        ))}
      </View>
    </View>
  )
}

/** Pops in, then grows and shrinks a little, each in its own time; all jump once it's starred. */
function TwinklingStar({
  index,
  x,
  y,
  size,
  turn,
  time,
  jump,
}: (typeof STARS)[number] & { index: number; time: SharedValue<number>; jump: SharedValue<number> }) {
  const still = useReducedMotion()
  const shown = useSharedValue(0)
  useEffect(() => {
    shown.value = still ? 1 : withDelay(350 + index * 90, withTiming(1, { duration: 480, easing: Easing.out(Easing.back(2)) }))
  }, [still, shown, index])
  const place = useAnimatedStyle(() => {
    const out = 0.4 + shown.value * 0.6 + jump.value * 0.16
    const scale = Math.max(0, shown.value) * (1 + Math.sin(time.value + index * 1.7) * 0.08 + jump.value * 0.3)
    return {
      opacity: Math.min(1, shown.value),
      transform: [{ translateX: x * out }, { translateY: y * out }, { rotate: `${turn}deg` }, { scale }],
    }
  })
  return (
    <Animated.View style={[styles.starAt, place]}>
      <Icon ios="star.fill" md="star" size={size} color={GOLD} />
    </Animated.View>
  )
}

// ---- Over the setup steps: small marks for what's being connected

/** Lunal and GitHub, joined once it's connected. */
export function GithubLink({ done }: { done: boolean }) {
  const c = useColors()
  return (
    <View style={styles.link}>
      <Sticker width={62} />
      <View style={styles.joint}>
        {done ? (
          <View style={[styles.joined, { backgroundColor: c.successSoft }]}>
            <Icon ios="checkmark" md="check" size={12} color={c.success} />
          </View>
        ) : (
          [0, 1, 2].map((i) => <View key={i} style={[styles.jointDot, { backgroundColor: c.fgFaint }]} />)
        )}
      </View>
      <View style={[styles.markTile, styles.github, { backgroundColor: c.surface, borderColor: c.border }]}>
        <GitHubIcon size={32} color={c.foreground} />
      </View>
    </View>
  )
}

/** A few marks side by side, overlapping, the middle one on top. */
export function Marks({ ids }: { ids: string[] }) {
  return (
    <View style={styles.link}>
      {ids.slice(0, 3).map((id, i) => (
        <View
          key={id}
          style={{
            marginHorizontal: -5,
            zIndex: i === 1 ? 1 : 0,
            transform: [{ rotate: `${(i - 1) * 8}deg` }, { translateY: i === 1 ? -4 : 2 }],
          }}
        >
          <MarkTile id={id} size={58} />
        </View>
      ))}
    </View>
  )
}

export function EnvironmentMark() {
  const c = useColors()
  return (
    <View style={styles.link}>
      <View style={[styles.markTile, styles.github, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Icon ios="square.3.layers.3d" md="layers" size={30} color={c.foreground} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  words: { width: '100%', maxWidth: 480, minHeight: 116, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 12, paddingBottom: 18 },
  box: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  art: { width: WIDTH, alignItems: 'center', justifyContent: 'center' },
  center: { width: WIDTH, height: HEIGHT, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, opacity: 0.7 },
  orbiting: { position: 'absolute' },
  markTile: {
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
  },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, boxShadow: '0 1px 2px rgba(0,0,0,0.04)' },
  // The phone's end stands clear of the words under it, or its top of the bar over it.
  standing: { flex: 1, justifyContent: 'flex-end', paddingBottom: 14 },
  hanging: { flex: 1, justifyContent: 'flex-start', paddingTop: 6 },
  app: { flex: 1, paddingHorizontal: 9 },
  talk: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 5, paddingBottom: 10 },
  greeting: { position: 'absolute', left: 0, right: 0, bottom: 70, alignItems: 'center', gap: 12 },
  greetingText: { fontSize: 14, fontWeight: '500', letterSpacing: -0.2 },
  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '86%',
    borderRadius: 14,
    borderBottomRightRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  said: { fontSize: 13.5, lineHeight: 19 },
  steps: { gap: 9, paddingTop: 18 },
  step: { height: 18, flexDirection: 'row', alignItems: 'center', gap: 7 },
  stepText: { fontSize: 12.5 },
  stepFile: {
    flexShrink: 1,
    fontFamily: monoFont,
    fontSize: 11,
    borderRadius: 5,
    overflow: 'hidden',
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  stepCount: { fontSize: 11.5, fontWeight: '500', fontVariant: ['tabular-nums'] },
  working: { height: 20, justifyContent: 'center' },
  composer: {
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
    gap: 8,
    boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
  },
  // Two lines from the start, so the box doesn't grow as it's typed.
  prompt: { fontSize: 13.5, lineHeight: 19, minHeight: 38 },
  composerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  chipText: { fontSize: 11.5, fontWeight: '500' },
  send: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  under: { height: 30, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10 },
  branch: { fontFamily: monoFont, fontSize: 11 },
  home: { width: 98, height: 3.5, borderRadius: 2, alignSelf: 'center', marginTop: 5, marginBottom: 6 },
  notices: { height: NOTICE, marginHorizontal: 9, marginTop: 20 },
  landing: { position: 'absolute', left: 0, right: 0, top: 0 },
  notice: {
    height: NOTICE,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 18,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
  },
  noticeText: { flex: 1, gap: 2 },
  noticeTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noticeTitle: { flex: 1, fontSize: 14, fontWeight: '600' },
  when: { fontSize: 12 },
  small: { fontSize: 13, lineHeight: 18 },
  appIcon: { width: 34, height: 34, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth },
  bar: { height: 34, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, marginTop: 46 },
  barTitle: { flex: 1, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  round: { width: 30, height: 30, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  file: { height: 34, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14 },
  path: { flex: 1, fontSize: 12 },
  count: { fontSize: 12, fontWeight: '500', fontVariant: ['tabular-nums'] },
  unchanged: { height: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  unchangedText: { fontSize: 11 },
  codeLine: { height: 23, flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  codeText: { fontFamily: monoFont, fontSize: 11 },
  lineNumber: { width: 26, textAlign: 'right', marginRight: 7 },
  sign: { width: 12 },
  // In front of the phone: a small pill, then the pull request in a wider one.
  over: { position: 'absolute', bottom: 22, left: 0, right: 0, height: 50, alignItems: 'center', justifyContent: 'center' },
  pull: {
    position: 'absolute',
    borderRadius: 25,
    flexDirection: 'row',
    alignItems: 'center',
    boxShadow: '0 8px 20px rgba(0,0,0,0.18)',
  },
  ask: { height: 38, gap: 6, paddingLeft: 13, paddingRight: 15 },
  askText: { fontSize: 13.5, fontWeight: '600', letterSpacing: -0.1 },
  opened: { height: 50, maxWidth: 300, gap: 10, paddingLeft: 8, paddingRight: 14, borderWidth: StyleSheet.hairlineWidth },
  pullTile: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  pullWords: { flexShrink: 1, gap: 1 },
  pullText: { fontSize: 13.5, fontWeight: '600', letterSpacing: -0.1 },
  pullNote: { fontSize: 12 },
  // The sticker's straight bottom edge stands on the hero's.
  hero: { alignItems: 'center', justifyContent: 'flex-end', overflow: 'hidden' },
  repo: { paddingHorizontal: 16, paddingTop: 14 },
  repoTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  repoName: { flexShrink: 1, fontSize: 15 },
  repoOwn: { fontWeight: '600' },
  about: { fontSize: 13, lineHeight: 18, marginTop: 6 },
  starButton: {
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderRadius: 11,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 14,
  },
  sky: { position: 'absolute', top: 6, alignSelf: 'center', width: 0, height: 0, alignItems: 'center', justifyContent: 'center' },
  starAt: { position: 'absolute' },
  link: { height: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  joint: { width: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  jointDot: { width: 4, height: 4, borderRadius: 2 },
  joined: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  github: { width: 60, height: 60, borderRadius: 16 },
})
