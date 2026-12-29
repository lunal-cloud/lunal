import { useRef, useState } from 'react'
import { Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View } from 'react-native'
import Button from '@/components/Button'
import Icon from '@/components/Icon'
import { HandoffArt, Pictured, ReviewArt, Rise, WelcomeArt } from '@/components/onboarding/Art'
import Frame, { INTRO_PAGES, type IntroPage, Titles } from '@/components/onboarding/Frame'
import { Text } from '@/components/Text'
import { haptics } from '@/lib/feedback'
import { GOALS, goalById, saveGoals, savedGoals, setWelcomed } from '@/lib/goals'
import { useColors } from '@/lib/theme'

const COPY: Record<IntroPage, { title: string; line: string }> = {
  welcome: { title: 'Welcome to Lunal', line: 'Run Claude Code, Codex and more in the cloud, right from your phone.' },
  goals: { title: 'What do you want done?', line: 'Pick as many as you like.' },
  handoff: { title: 'Just say what you want', line: 'Your agent starts on its own cloud machine.' },
  review: { title: 'Read it, then ship it', line: 'See every change, then open a pull request.' },
}

/** What Lunal does, in a few pages to swipe through, before signing in. Once per phone. */
export default function Intro({ onDone, onClose }: { onDone: (to: 'signup' | 'signin') => void; onClose?: () => void }) {
  const { width } = useWindowDimensions()
  const pager = useRef<ScrollViewInstance>(null)
  const [index, setIndex] = useState(0)
  const [goals, setGoals] = useState(savedGoals)
  const page = INTRO_PAGES[index]!
  const goal = goalById(goals[0]) ?? GOALS[0]

  const turnTo = (to: number) => pager.current?.scrollTo({ x: to * width, animated: true })
  const done = (to: 'signup' | 'signin') => {
    setWelcomed()
    onDone(to)
  }
  // In the order picked: the first one leads.
  const toggle = (id: string) => {
    const next = goals.includes(id) ? goals.filter((other) => other !== id) : [...goals, id]
    haptics.select()
    setGoals(next)
    saveGoals(next)
  }

  return (
    <Frame
      page={page}
      onBack={index > 0 ? () => turnTo(index - 1) : undefined}
      onClose={onClose}
      actions={
        <>
          <Button
            label={page === 'review' ? 'Get started' : 'Continue'}
            onPress={() => (page === 'review' ? done('signup') : turnTo(index + 1))}
          />
          {page === 'welcome' && <Button label="I already have an account" variant="ghost" onPress={() => done('signin')} />}
        </>
      }
    >
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent }) => {
          const at = Math.round(nativeEvent.contentOffset.x / width)
          if (at !== index && INTRO_PAGES[at]) setIndex(at)
        }}
      >
        {INTRO_PAGES.map((id, i) => (
          <View key={id} accessibilityElementsHidden={i !== index} style={[styles.page, { width }]}>
            {id === 'goals' ? (
              <ScrollView style={styles.wide} contentContainerStyle={styles.goals} showsVerticalScrollIndicator={false}>
                <Titles {...COPY.goals} />
                <Goals on={i === index} picked={goals} onToggle={toggle} />
              </ScrollView>
            ) : (
              <Pictured {...COPY[id]}>
                {/* Another goal is another picture, played from the start. */}
                {(height) =>
                  id === 'welcome' ? (
                    <WelcomeArt on={i === index} />
                  ) : id === 'handoff' ? (
                    <HandoffArt key={goal.id} on={i === index} goal={goal} height={height} />
                  ) : (
                    <ReviewArt key={goal.id} on={i === index} goal={goal} height={height} />
                  )
                }
              </Pictured>
            )}
          </View>
        ))}
      </ScrollView>
    </Frame>
  )
}

function Goals({ on, picked, onToggle }: { on: boolean; picked: string[]; onToggle: (id: string) => void }) {
  const c = useColors()
  return (
    <View style={styles.grid}>
      {GOALS.map(({ id, label, ios, md }, i) => {
        const chosen = picked.includes(id)
        return (
          <Rise key={id} on={on} delay={60 + i * 50} style={styles.cell}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={label}
              accessibilityState={{ checked: chosen }}
              onPress={() => onToggle(id)}
              style={({ pressed }) => [
                styles.goal,
                { backgroundColor: chosen ? c.brandSoft : c.surface, borderColor: chosen ? c.brand : c.border },
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.goalIcon, { backgroundColor: chosen ? c.brand : c.wash }]}>
                <Icon ios={ios} md={md} size={22} color={chosen ? c.onBrand : c.foreground} />
              </View>
              <Text style={[styles.goalLabel, { color: c.foreground }]}>{label}</Text>
              <View style={[styles.check, chosen ? { backgroundColor: c.brand, borderColor: c.brand } : { borderColor: c.borderStrong }]}>
                {chosen && <Icon ios="checkmark" md="check" size={10} color={c.onBrand} />}
              </View>
            </Pressable>
          </Rise>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center' },
  wide: { width: '100%' },
  goals: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    justifyContent: 'center',
    gap: 26,
    paddingHorizontal: 24,
    paddingVertical: 20,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  cell: { flexGrow: 1, flexBasis: '45%' },
  goal: {
    minHeight: 122,
    justifyContent: 'space-between',
    gap: 14,
    borderRadius: 18,
    borderCurve: 'continuous',
    borderWidth: 1,
    padding: 14,
  },
  pressed: { transform: [{ scale: 0.97 }] },
  goalIcon: { width: 44, height: 44, borderRadius: 13, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  goalLabel: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2 },
  check: {
    position: 'absolute',
    top: 14,
    right: 14,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
