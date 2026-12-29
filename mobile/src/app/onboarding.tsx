import { router, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { type ReactNode, useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { BotIcon, GitHubIcon, GoogleIcon, PlaceIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import { Row, Section } from '@/components/Card'
import Icon from '@/components/Icon'
import Loader from '@/components/Loader'
import { LogoTile } from '@/components/Logo'
import { AwayArt, EnvironmentMark, GithubLink, Marks, Pictured, StarArt } from '@/components/onboarding/Art'
import Community from '@/components/onboarding/Community'
import GithubStep from '@/components/onboarding/GithubStep'
import Intro from '@/components/onboarding/Intro'
import Frame, { SETUP_PAGES, type SetupPage, Titles } from '@/components/onboarding/Frame'
import StartFrom from '@/components/onboarding/StartFrom'
import { PlanBuy, PlanCard, PlanMore, usePlan } from '@/components/Plan'
import { Text } from '@/components/Text'
import { useBilling } from '@/hooks/useBilling'
import { useGithubStatus } from '@/hooks/useGithub'
import { type MeUser, useGetMe, useSaveOnboarding } from '@/hooks/useMe'
import { dismissOnboarding, githubReady, type OnboardingStep, useOnboardingSteps } from '@/hooks/useOnboarding'
import { type CredentialKind, useAgentCatalog, useCredentials, useProviderCatalog } from '@/hooks/useProviders'
import { usePurchases } from '@/hooks/usePurchases'
import { useStartEmpty } from '@/hooks/useStartEmpty'
import { apiErrorMessage } from '@/lib/api'
import { REPO } from '@/lib/community'
import { haptics, notify } from '@/lib/feedback'
import { GOALS, goalById, savedGoals } from '@/lib/goals'
import { canAskForPush, registerForPush } from '@/lib/push'
import { shortLine } from '@/lib/shortLines'
import { useColors } from '@/lib/theme'

const COPY: Record<Exclude<SetupPage, 'plan'>, { title: string; line: string }> = {
  heard: { title: 'Where did you hear about Lunal?', line: 'It helps us know what’s working.' },
  github: { title: 'What will agents build?', line: 'Your own repos, or something new.' },
  agent: { title: 'Add a coding agent', line: 'Use your own plan or API key.' },
  sandbox: { title: 'Choose a sandbox provider', line: 'Where agents run, on your own account.' },
  environment: { title: 'Where do tasks start?', line: 'Pick a repo, or continue without one.' },
  notify: { title: 'It works while you’re away', line: 'Hear about it when an agent finishes.' },
  star: { title: 'Join the community', line: 'A star helps more people find Lunal.' },
}
/** The GitHub step once it's connected, and on a server without the GitHub App. */
const GITHUB_CONNECTED = { title: 'GitHub is connected', line: 'Agents can use the repos you picked.' }
const GITHUB_OFF = { title: 'Connect GitHub', line: 'Agents work on your repos.' }

/** What a task can't start without. Each can wait, and New task opens the first that's still missing. */
const NEEDED: SetupPage[] = ['github', 'agent', 'sandbox', 'environment']

/** After signing in: a new account's first steps, then the plan. It opens on the first step that isn't done. */
export default function Onboarding() {
  const { data: me } = useGetMe()
  // From Settings' Testing: all of it, the intro too, as a new account sees it.
  const params = useLocalSearchParams<{ trial?: string; step?: string }>()
  const trial = params.trial === '1'
  const [intro, setIntro] = useState(trial)
  if (intro) return <Intro onDone={() => setIntro(false)} onClose={() => router.back()} />
  return me ? <Steps me={me} trial={trial} start={SETUP_PAGES.find((id) => id === params.step)} /> : <Loader />
}

/**
 * `trial`: every page from the first, and none of it is saved as this account's onboarding.
 * `start`: the page it was opened for, instead of the first that isn't done.
 */
function Steps({ me, trial, start }: { me: MeUser; trial: boolean; start?: SetupPage }) {
  const c = useColors()
  const steps = useOnboardingSteps(me)
  const github = useGithubStatus().data
  const empty = useStartEmpty()
  const save = useSaveOnboarding()
  const { canBuy } = usePurchases()
  const [step, setStep] = useState<SetupPage | null>(trial ? 'heard' : (start ?? null))
  // Been through it before, and only here for what's missing since.
  const [again] = useState(!trial && !!me.onboardedAt)
  const [canAsk, setCanAsk] = useState(false)
  const [asking, setAsking] = useState(false)
  const [starred, setStarred] = useState(false)
  useEffect(() => {
    void canAskForPush().then(setCanAsk)
  }, [])

  const current = step ?? (steps.loading ? null : steps.next)
  const pages = SETUP_PAGES.filter((id) => {
    if (trial || id === current) return true
    // Without GitHub there are no repos to pick from.
    if (id === 'environment' && !steps.steps.includes('environment')) return false
    if (again) return NEEDED.includes(id)
    return id === 'notify' ? canAsk : id === 'plan' ? canBuy : true
  })
  const index = current ? pages.indexOf(current) : 0
  // Nothing is picked until they do, also when trying it out with an answer already saved.
  const saved = trial ? '' : (me.heardFrom ?? '')
  const [heard, setHeard] = useState(!saved || PLACES.some((place) => place.name === saved) ? saved : 'Other')

  const close = () => {
    if (!trial) dismissOnboarding(me.id)
    router.back()
  }
  const go = () => {
    const next = pages[index + 1]
    if (next) setStep(next)
    else router.back()
  }
  /** In an empty project: the environment its tasks start in is made here, then on to the next step. */
  const startEmpty = async () => {
    if (!(await empty.start())) return
    haptics.success()
    go()
  }
  const next = async () => {
    // Nothing picked: tasks start in an empty project.
    if (!trial && current === 'environment' && !steps.done.environment && empty.none) return startEmpty()
    try {
      if (!trial && current === 'heard' && heard !== me.heardFrom) await save.mutateAsync({ heardFrom: heard })
      if (current === 'notify') {
        setAsking(true)
        await registerForPush(true)
        setAsking(false)
      }
      if (!trial && current === 'star') {
        // The server only calls it finished with these connected; what was left for later stays for later.
        if (steps.done.github && steps.done.agent && steps.done.sandbox) await save.mutateAsync({ complete: true })
        else dismissOnboarding(me.id)
        haptics.success()
      }
      go()
    } catch (error) {
      haptics.error()
      notify("Couldn't save that", apiErrorMessage(error))
    }
  }

  const star = () => {
    haptics.success()
    setStarred(true)
    void WebBrowser.openBrowserAsync(`https://github.com/${REPO}`)
  }

  const back = index > 0 ? () => setStep(pages[index - 1]!) : undefined
  if (!current) {
    return (
      <Frame page="heard" onClose={close} actions={null}>
        <Loader />
      </Frame>
    )
  }
  if (current === 'plan') return <PlanStep trial={trial} onBack={back} onDone={() => router.back()} />

  const needed = NEEDED.includes(current)
  const unstarred = current === 'star' && !starred
  const ready = current === 'heard' ? !!heard : ['environment', 'notify', 'star'].includes(current) || steps.done[current as OnboardingStep]
  const copy =
    current !== 'github' ? COPY[current] : github?.configured === false ? GITHUB_OFF : githubReady(github) ? GITHUB_CONNECTED : COPY.github
  return (
    <Frame
      page={current}
      onBack={back}
      onClose={close}
      actions={
        <>
          <Button
            label={
              current === 'notify'
                ? 'Turn on notifications'
                : unstarred
                  ? 'Star on GitHub'
                  : index < pages.length - 1
                    ? 'Continue'
                    : again
                      ? 'Done'
                      : 'Start using Lunal'
            }
            disabled={!ready || empty.pending}
            loading={(save.isPending && !unstarred) || asking}
            icon={unstarred ? <GitHubIcon size={17} color={c.background} /> : undefined}
            onPress={() => (unstarred ? star() : void next())}
          />
          {needed && !ready && <Button label="Do this later" variant="ghost" onPress={go} />}
          {current === 'notify' && <Button label="Not now" variant="ghost" disabled={asking} onPress={go} />}
          {unstarred && <Button label="Not now" variant="ghost" loading={save.isPending} onPress={() => void next()} />}
        </>
      }
    >
      <Animated.View key={current} entering={FadeIn.duration(200)} style={styles.fill}>
        {current === 'notify' ? (
          <Pictured {...COPY.notify}>{(height) => <AwayArt goal={goalById(savedGoals()[0]) ?? GOALS[0]} height={height} />}</Pictured>
        ) : current === 'star' ? (
          <>
            <Pictured {...COPY.star}>{(height) => <StarArt repo={REPO} starred={starred} height={height} />}</Pictured>
            <Community />
          </>
        ) : (
          <ScrollView contentContainerStyle={styles.body}>
            <View style={styles.head}>
              {current === 'github' && <GithubLink done={steps.done.github && !steps.withoutGithub} />}
              {current === 'agent' && <Marks ids={['codex', 'claude-code', 'opencode']} />}
              {current === 'sandbox' && <Marks ids={['vercel', 'modal', 'sprites']} />}
              {current === 'environment' && <EnvironmentMark />}
              <Titles {...copy} />
            </View>
            {current === 'heard' && <Heard value={heard} onChange={setHeard} />}
            {current === 'github' && (
              <GithubStep
                without={{
                  chosen: steps.withoutGithub,
                  pending: empty.pending,
                  onChoose: () => void startEmpty(),
                }}
              />
            )}
            {current === 'agent' && <Connect kind="AGENT" />}
            {current === 'sandbox' && <Connect kind="SANDBOX" />}
            {current === 'environment' && (
              <StartFrom empty={{ none: empty.none, pending: empty.pending, onChoose: () => void startEmpty() }} onPicked={go} />
            )}
          </ScrollView>
        )}
      </Animated.View>
    </Frame>
  )
}

/** Last: the plan. */
function PlanStep({ trial, onBack, onDone }: { trial: boolean; onBack?: () => void; onDone: () => void }) {
  // Trying it out with the plan already: it stays open to be looked at.
  const [had] = useState(useBilling().data?.licensed)
  const plan = usePlan(() => (trial && had ? undefined : onDone()))
  return (
    <Frame
      page="plan"
      onBack={onBack}
      actions={
        <>
          <PlanBuy {...plan} />
          <Button label="Not now" variant="ghost" disabled={!!plan.busy} onPress={onDone} />
        </>
      }
    >
      <Animated.View entering={FadeIn.duration(200)} style={styles.fill}>
        <ScrollView contentContainerStyle={[styles.body, styles.plan]}>
          <PlanCard {...plan} />
          <View style={styles.others}>
            <PlanMore {...plan} />
          </View>
        </ScrollView>
      </Animated.View>
    </Frame>
  )
}

const PLACES: { name: string; icon: (color: string) => ReactNode }[] = [
  { name: 'X (Twitter)', icon: (color) => <PlaceIcon place="x" color={color} /> },
  { name: 'YouTube', icon: (color) => <PlaceIcon place="youtube" color={color} /> },
  { name: 'Reddit', icon: (color) => <PlaceIcon place="reddit" color={color} /> },
  { name: 'Hacker News', icon: (color) => <PlaceIcon place="hackernews" color={color} /> },
  { name: 'Google search', icon: () => <GoogleIcon /> },
  { name: 'An AI assistant', icon: (color) => <BotIcon color={color} /> },
  { name: 'A friend or colleague', icon: (color) => <Icon ios="person.2" md="group" size={18} color={color} /> },
  { name: 'Other', icon: (color) => <Icon ios="ellipsis" md="more_horiz" size={18} color={color} /> },
]

function Heard({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const c = useColors()
  return (
    <View accessibilityRole="radiogroup" style={styles.places}>
      {PLACES.map(({ name, icon }) => {
        const on = name === value
        return (
          <Pressable
            key={name}
            accessibilityRole="radio"
            accessibilityLabel={name}
            accessibilityState={{ checked: on }}
            onPress={() => {
              if (!on) haptics.select()
              onChange(name)
            }}
            style={({ pressed }) => [
              styles.place,
              { borderColor: on ? c.borderFocus : c.border, backgroundColor: on || pressed ? c.wash : c.surface },
            ]}
          >
            {icon(name.startsWith('X') ? c.foreground : c.fgMuted)}
            <Text style={[styles.placeName, { color: c.foreground }]}>{name}</Text>
            {on && <Icon ios="checkmark" md="check" size={15} color={c.foreground} />}
          </Pressable>
        )
      })}
    </View>
  )
}

/** The ones most people pick come first. */
const FEATURED: Record<CredentialKind, string[]> = { AGENT: ['claude-code', 'codex', 'opencode'], SANDBOX: ['modal', 'vercel', 'sprites'] }

function Connect({ kind }: { kind: CredentialKind }) {
  const c = useColors()
  const agents = useAgentCatalog()
  const providers = useProviderCatalog()
  const credentials = useCredentials()
  const catalog = (kind === 'AGENT' ? agents.data : providers.data) ?? []
  const connected = new Set(credentials.data?.flatMap((key) => (key.kind === kind && key.status === 'VALID' ? [key.provider] : [])))
  const [all, setAll] = useState(false)
  const rank = (id: string) => (connected.has(id) ? -1 : FEATURED[kind].includes(id) ? FEATURED[kind].indexOf(id) : 99)
  const sorted = [...catalog].sort((a, b) => rank(a.id) - rank(b.id))
  const first = sorted.filter((item) => rank(item.id) < 99)
  const shown = all || !first.length ? sorted : first
  return (
    <Section>
      {shown.map((item, i) => (
        <Row
          key={item.id}
          first={i === 0}
          title={item.name}
          line={shortLine(item)}
          lines={1}
          tile={<LogoTile id={item.id} name={item.name} />}
          right={connected.has(item.id) ? <Icon ios="checkmark.circle.fill" md="check_circle" size={18} color={c.success} /> : undefined}
          chevron={!connected.has(item.id)}
          onPress={() => router.push({ pathname: '/connect', params: { kind, provider: item.id } })}
        />
      ))}
      {shown.length < sorted.length && (
        <Row
          title={`Show all ${sorted.length}`}
          tile={
            <View style={styles.more}>
              <Icon ios="ellipsis" md="more_horiz" size={17} color={c.fgMuted} />
            </View>
          }
          chevron={false}
          onPress={() => setAll(true)}
        />
      )}
    </Section>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 16, paddingBottom: 20, gap: 24 },
  head: { alignItems: 'center', gap: 14 },
  // As wide as the logos' tiles above it.
  more: { width: 36, alignItems: 'center' },
  others: { gap: 8 },
  plan: { flexGrow: 1, justifyContent: 'center', gap: 14 },
  places: { gap: 8 },
  place: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
  },
  placeName: { flex: 1, fontSize: 15 },
})
