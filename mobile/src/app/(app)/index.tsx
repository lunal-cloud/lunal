import { Image } from 'expo-image'
import { router, usePathname } from 'expo-router'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import AboveKeyboard, { useLift } from '@/components/AboveKeyboard'
import Chip from '@/components/Chip'
import HideKeyboard from '@/components/HideKeyboard'
import Icon from '@/components/Icon'
import Logo from '@/components/Logo'
import { usePicker } from '@/components/Picker'
import { Text } from '@/components/Text'
import UsageGauge from '@/components/UsageGauge'
import Composer, { type ComposerCommand } from '@/components/tasks/Composer'
import { connectChoices, openConnect, useAccessMenu, useAgentMenu } from '@/components/tasks/useAgentMenu'
import { useBilling } from '@/hooks/useBilling'
import { useNeedsPlan } from '@/hooks/useNeedsPlan'
import { EMPTY_PROJECT, isEmptyProject, startsFrom, useEnvironments } from '@/hooks/useEnvironments'
import { useRepoBranches } from '@/hooks/useGithub'
import { useGreeting } from '@/hooks/useGreeting'
import { useHarnesses } from '@/hooks/useHarnesses'
import { useGetMe } from '@/hooks/useMe'
import { useOnboardingSteps } from '@/hooks/useOnboarding'
import {
  effortChoices,
  hasListedModels,
  machineLabel,
  OS_NAMES,
  resolveModel,
  type SandboxOs,
  useAgentCatalog,
  useCredentials,
  useCredentialSizes,
  useProviderCatalog,
  withKeyModels,
} from '@/hooks/useProviders'
import { useSettings } from '@/hooks/useSettings'
import { useStartEmpty } from '@/hooks/useStartEmpty'
import { type TaskPicks, usePrepareTask } from '@/hooks/usePrepareTask'
import { newTaskId, useCreateTask } from '@/hooks/useTasks'
import { apiErrorCode, apiErrorMessage } from '@/lib/api'
import { useAttachments } from '@/lib/attachments'
import { haptics, notify } from '@/lib/feedback'
import { getPref, setPref, useAccessMode, usePref } from '@/lib/prefs'
import { useColors, useIsDark } from '@/lib/theme'

const DRAFT = 'lunal.new-task.draft'

/** New task: what to do, where (environment, branch, sandbox) and with what (agent, model), as on web. */
export default function NewTask() {
  const c = useColors()
  const isDark = useIsDark()
  const insets = useSafeAreaInsets()
  const greeting = useGreeting()
  const environments = useEnvironments()
  const credentials = useCredentials()
  const providers = useProviderCatalog()
  const agents = useAgentCatalog()
  const settings = useSettings()
  const billing = useBilling()
  const needsPlan = useNeedsPlan()
  const { data: me } = useGetMe()
  const setup = useOnboardingSteps(me)
  const { harnesses } = useHarnesses()
  const create = useCreateTask()
  const attachments = useAttachments()
  const [access, setAccess] = useAccessMode()
  // The screen that's open now, for a start that fails after you've gone elsewhere.
  const pathname = usePathname()
  const at = useRef(pathname)
  useEffect(() => {
    at.current = pathname
  }, [pathname])
  const accessMenu = useAccessMenu(access, setAccess)
  const defaults = settings.data?.defaults

  // The picks stay on this phone; one that's gone since (a removed key) falls back to the saved defaults.
  const [environmentId, setEnvironmentId] = usePref('lunal.new-task.environment')
  const [sandboxKey, setSandboxKey] = usePref('lunal.new-task.sandbox')
  const [agentKey, setAgentKey] = usePref('lunal.new-task.agent')
  const [model, setModel] = usePref('lunal.new-task.model')
  const [effort, setEffort] = usePref('lunal.new-task.effort')
  const [size, setSize] = usePref('lunal.new-task.size')
  const [os, setOs] = useState<SandboxOs>('linux')

  const keysOf = (kind: 'SANDBOX' | 'AGENT') => (credentials.data ?? []).filter((x) => x.kind === kind && x.status === 'VALID')
  const sandboxKeys = keysOf('SANDBOX')
  const agentKeys = keysOf('AGENT')
  const environment = environments.data?.find((e) => e.id === environmentId) ?? environments.data?.[0]
  const firstRepo = environment?.repos[0]
  /** Its tasks start in an empty folder: no repo, no branch, and no need for GitHub. What there is without any environment, too. */
  const fromEmpty = environment ? isEmptyProject(environment) : !!environments.data
  const emptyProject = useStartEmpty()
  const startEmpty = async () => {
    const project = await emptyProject.start()
    if (project) setEnvironmentId(project.id)
    return project
  }

  // The branch it starts from (its first repo's): the environment's, or the repo's default, unless another is picked.
  const branches = useRepoBranches(firstRepo?.fullName ?? null)
  const environmentBranch = firstRepo?.baseBranch ?? branches.data?.defaultBranch ?? ''
  const [picked, setPicked] = useState<{ environment: string; branch: string } | null>(null)
  const branch = picked && picked.environment === environment?.id ? picked.branch : ''
  const shownBranch = branch || environmentBranch

  const chosenSandbox =
    sandboxKeys.find((k) => k.id === sandboxKey) ?? sandboxKeys.find((k) => k.id === defaults?.sandboxCredentialId) ?? sandboxKeys[0]
  const chosenAgent =
    agentKeys.find((k) => k.id === agentKey) ?? agentKeys.find((k) => k.id === defaults?.agentCredentialId) ?? agentKeys[0]
  const agent = withKeyModels(
    agents.data?.find((a) => a.id === chosenAgent?.provider),
    chosenAgent,
  )
  const chosenModel = resolveModel(agent, model || defaults?.model || '')
  const chosenEffort = effort || defaults?.effort || ''
  const provider = providers.data?.find((p) => p.id === chosenSandbox?.provider)
  // This key's sizes (locked past its account's limits), or the provider's until they load.
  const keySizes = useCredentialSizes(chosenSandbox?.id ?? '')
  const machine = keySizes.data ?? provider ?? { sizes: [] }
  const lockedPlatforms = keySizes.data?.lockedPlatforms ?? {}
  const platform = os === 'linux' || lockedPlatforms[os] ? undefined : provider?.platforms?.find((p) => p.os === os)
  const chosenOs: SandboxOs = platform ? os : 'linux'
  const sizes = !platform
    ? machine.sizes
    : platform.sizes
      ? machine.sizes.map((s) =>
          s.unavailable || platform.sizes!.includes(s.id) ? s : { ...s, unavailable: `Not on ${OS_NAMES[platform.os]}` },
        )
      : []
  const pickable = sizes.filter((s) => !s.unavailable)
  const chosenSize = pickable.find((s) => s.id === size) ?? pickable.find((s) => s.id === defaults?.size) ?? pickable[0]
  const shownMachine = chosenSize ?? (platform ? undefined : machine.fixedSize)
  const sizeLabel = platform && !platform.sizes ? platform.fixedLabel : shownMachine && machineLabel(shownMachine)

  const agentMenu = useAgentMenu({
    agent,
    harnesses,
    harness: chosenAgent?.id,
    onHarnessChange: (id) => {
      setAgentKey(id)
      setModel('')
      setEffort('')
    },
    model: chosenModel,
    effort: chosenEffort,
    onSelect: (next) => {
      if (next.model !== undefined) setModel(next.model)
      if (next.effort !== undefined) setEffort(next.effort)
    },
    modelsListed: hasListedModels(chosenAgent, agent),
    modelsDiscovering: !!chosenAgent?.modelsDiscovering,
  })

  const nameOf = (id: string) => providers.data?.find((p) => p.id === id)?.name ?? id
  const openSandbox = usePicker({
    title: 'Sandbox',
    pages: [
      {
        key: 'sandbox',
        label: 'Provider',
        value: provider?.name,
        icon: provider && <Logo id={provider.id} size={16} />,
        selected: chosenSandbox?.id,
        choices: connectChoices(
          sandboxKeys.map((k) => ({
            id: k.id,
            mark: k.provider,
            label: nameOf(k.provider),
            hint: sandboxKeys.length > 1 ? k.label : undefined,
          })),
          (providers.data ?? []).filter((p) => !sandboxKeys.some((k) => k.provider === p.id)).map((p) => ({ id: p.id, label: p.name })),
          'Connect a provider',
        ),
        onPick: (id) => (id.startsWith('none:') ? () => openConnect('SANDBOX', id.slice(5)) : setSandboxKey(id)),
      },
      ...(sizes.length
        ? [
            {
              key: 'size',
              label: 'Size',
              value: sizeLabel,
              selected: chosenSize?.id,
              choices: sizes.map((s) => ({ id: s.id, label: machineLabel(s), hint: s.unavailable, disabled: !!s.unavailable })),
              onPick: (id: string) => setSize(id),
            },
          ]
        : []),
      ...(provider?.platforms?.length
        ? [
            {
              key: 'os',
              label: 'Operating system',
              value: OS_NAMES[chosenOs],
              selected: chosenOs,
              choices: (['linux', 'macos', 'windows'] as const).map((value) => {
                const offered = value === 'linux' ? null : provider.platforms!.find((p) => p.os === value)
                const locked = value === 'linux' ? undefined : lockedPlatforms[value]
                return {
                  id: value,
                  label: OS_NAMES[value],
                  detail: offered?.note,
                  disabled: value !== 'linux' && (!offered || !!locked),
                  hint: value !== 'linux' && !offered ? `Not on ${provider.name}` : locked,
                }
              }),
              onPick: (id: string) => setOs(id as SandboxOs),
            },
          ]
        : []),
    ],
  })

  const openEnvironment = usePicker({
    title: 'Environment',
    pages: [
      {
        key: 'environment',
        label: 'Environment',
        selected: environment?.id,
        choices: (environments.data ?? []).map((e) => {
          const from = startsFrom(e)
          return { id: e.id, label: e.name, detail: e.name === from ? undefined : from }
        }),
        onPick: setEnvironmentId,
        actions: [
          // Starting without a repo: made when it's first picked, then it's in the list like any other.
          ...(emptyProject.none
            ? [
                {
                  label: EMPTY_PROJECT,
                  icon: <Icon ios="folder" md="folder" size={18} color={c.fgMuted} />,
                  onPress: () => void startEmpty(),
                },
              ]
            : []),
          {
            label: 'New environment',
            icon: <Icon ios="plus" md="add" size={18} color={c.fgMuted} />,
            onPress: () => router.push({ pathname: '/environment/[id]', params: { id: 'new' } }),
          },
          {
            label: 'Manage environments',
            icon: <Icon ios="gearshape" md="settings" size={18} color={c.fgMuted} />,
            onPress: () => router.navigate('/environments'),
          },
        ],
      },
    ],
  })

  const openBranch = usePicker({
    title: 'Branch',
    pages: [
      {
        key: 'branch',
        label: 'Start from',
        mono: true,
        selected: shownBranch,
        choices: (branches.data?.branches ?? (shownBranch ? [shownBranch] : [])).map((name) => ({
          id: name,
          label: name,
          hint: name === branches.data?.defaultBranch ? 'default' : undefined,
        })),
        note: branches.isLoading ? 'Loading branches…' : undefined,
        onPick: (name) => environment && setPicked({ environment: environment.id, branch: name }),
      },
    ],
  })

  const needsSetup = !setup.loading && !!me && (!me.onboardedAt || setup.missing.length > 0)

  /** Where and with what the task runs, in an environment. */
  const picksIn = (environmentId: string): TaskPicks => ({
    environmentId,
    branch: branch && branch !== environmentBranch ? branch : undefined,
    sandboxCredentialId: chosenSandbox?.id,
    agentCredentialId: chosenAgent?.id,
    size: chosenSize?.id,
    os: chosenOs === 'linux' ? undefined : chosenOs,
  })
  // Its sandbox is got ready while it's typed, once everything it's picked from is here. A Mac is billed by the day: not ahead.
  const canPrepare =
    !!me &&
    !setup.loading &&
    !needsSetup &&
    !(firstRepo && setup.withoutGithub) &&
    !!chosenSandbox &&
    !!chosenAgent &&
    !keySizes.isLoading &&
    !(billing.data?.enabled && !billing.data.licensed) &&
    settings.data?.prepareAhead &&
    chosenOs === 'linux'

  const submit = async (text: string) => {
    if (needsSetup) return router.push('/onboarding')
    // Started without GitHub, but this environment has repos.
    if (firstRepo && setup.withoutGithub) return router.push({ pathname: '/onboarding', params: { step: 'github' } })
    if ((!environment && !environments.data) || !chosenSandbox || !chosenAgent)
      return notify("Couldn't start the task", "Your environments and keys haven't loaded. Check your connection, then try again.")
    if (billing.data?.enabled && !billing.data.licensed) return needsPlan()
    // No environment at all: the empty project's is made now.
    const target = environment ?? (emptyProject.pending ? undefined : await startEmpty())
    if (!target) return
    const files = await attachments.take().catch(() => null)
    if (!files) return notify("Couldn't read those files", 'Remove them and add them again.')
    const id = newTaskId()
    const { efforts, defaultEffort } = effortChoices(agent, chosenModel)
    // The task opens at once with the prompt and a "Starting" reply; the server catches up behind it.
    const saving = create.mutateAsync({
      id,
      repoFullName: firstRepo?.fullName,
      attachmentInfo: files.info.length ? files.info : undefined,
      ...picksIn(target.id),
      prompt: text,
      attachments: files.payload.length ? files.payload : undefined,
      model: (agent?.models.some((m) => m.id === chosenModel) ? chosenModel : agent?.models[0]?.id) || undefined,
      effort: (efforts.includes(chosenEffort) ? chosenEffort : defaultEffort) || undefined,
      access,
    })
    setPref(DRAFT, '')
    haptics.success()
    router.navigate({ pathname: '/tasks/[id]', params: { id } })
    try {
      await saving
    } catch (error) {
      // Back here with the prompt as it was, unless something else has been typed or opened since.
      if (!getPref(DRAFT)) setPref(DRAFT, text)
      files.restore()
      haptics.error()
      if (at.current === `/tasks/${id}`) router.navigate('/')
      const code = apiErrorCode(error)
      if (code === 'license_required') needsPlan()
      else
        notify(
          code === 'provider_network_limited'
            ? `${provider?.name ?? 'Your sandbox provider'} can’t run this task`
            : "Couldn't start the task",
          apiErrorMessage(error),
        )
    }
  }

  const own: ComposerCommand[] = [
    { name: 'model', description: 'Choose a model', open: () => agentMenu.open('model') },
    ...(agentMenu.efforts.length ? [{ name: 'effort', description: 'Choose the effort', open: () => agentMenu.open('effort') }] : []),
    { name: 'agent', description: 'Choose the agent', open: () => agentMenu.open('harness') },
    { name: 'sandbox', description: 'Choose the sandbox provider', open: () => openSandbox('sandbox') },
    { name: 'access', description: 'Choose what the agent may do without asking', open: () => accessMenu.open() },
  ]
  const bottom = Math.max(insets.bottom, 10)

  return (
    <AboveKeyboard slide rest={bottom} gap={8} style={{ backgroundColor: c.background }}>
      <Prepare picks={canPrepare && environment ? picksIn(environment.id) : null} />
      <Middle>
        <Image
          source={isDark ? require('@/assets/images/logo-sticker-dark.webp') : require('@/assets/images/logo-sticker.webp')}
          style={styles.logo}
          accessibilityIgnoresInvertColors
        />
        <Text maxFontSizeMultiplier={1.3} style={[styles.greeting, { color: c.fgMuted }]}>
          {greeting}
        </Text>
      </Middle>
      <View style={[styles.boxWrap, { paddingBottom: bottom, backgroundColor: c.background }]}>
        <View style={styles.over}>
          <View style={styles.start}>
            <Chip
              name="Environment"
              label={environment?.name ?? (fromEmpty ? EMPTY_PROJECT : 'Environment')}
              icon={
                fromEmpty ? (
                  <Icon ios="folder" md="folder" size={15} color={c.fgSubtle} />
                ) : (
                  <Icon ios="square.3.layers.3d" md="layers" size={15} color={c.fgSubtle} />
                )
              }
              onPress={() => openEnvironment()}
            />
          </View>
          <HideKeyboard />
        </View>
        <Composer
          draftKey={DRAFT}
          onSubmit={(text) => void submit(text)}
          placeholder={fromEmpty ? 'Describe what you want to build…' : 'Describe a change, a bug or a question…'}
          commands={chosenAgent?.commands?.length ? chosenAgent.commands : agent?.commands}
          own={own}
          attachments={attachments}
          footer={
            <ScrollView
              horizontal
              keyboardShouldPersistTaps="handled"
              showsHorizontalScrollIndicator={false}
              style={styles.fill}
              contentContainerStyle={styles.inside}
            >
              <Chip
                small
                name={provider ? `Sandbox, ${provider.name}` : 'Sandbox'}
                label={(chosenOs === 'linux' ? sizeLabel : OS_NAMES[chosenOs]) ?? provider?.name ?? 'Sandbox'}
                icon={provider && <Logo id={provider.id} size={13} />}
                onPress={() => openSandbox()}
              />
              <Chip
                small
                name="Model"
                label={agentMenu.label}
                icon={<Logo id={agentMenu.mark} size={13} />}
                onPress={() => agentMenu.open()}
              />
            </ScrollView>
          }
        />
        <View style={styles.under}>
          <View style={styles.start}>
            {firstRepo ? (
              <Chip
                name="Branch"
                mono
                label={shownBranch || 'Branch'}
                icon={<Icon ios="arrow.triangle.branch" md="account_tree" size={13} color={c.fgSubtle} />}
                onPress={() => openBranch()}
              />
            ) : null}
          </View>
          <Chip name="Access" label={accessMenu.label} onPress={() => accessMenu.open()} />
          <UsageGauge />
        </View>
      </View>
    </AboveKeyboard>
  )
}

/** Follows the box's text on its own, so the screen isn't drawn again with every key. */
function Prepare({ picks }: { picks: TaskPicks | null }) {
  const [text] = usePref(DRAFT)
  usePrepareTask(text, picks)
  return null
}

/**
 * Stays in the middle of what's left over the keyboard, moving half as far as the task box, which
 * covers what doesn't fit. Only moved, never laid out again: iOS stretched the greeting as it was.
 */
function Middle({ children }: { children: ReactNode }) {
  const { lift } = useLift()
  const centered = useAnimatedStyle(() => ({ transform: [{ translateY: lift.value / 2 }] }))
  return <Animated.View style={[styles.middle, centered]}>{children}</Animated.View>
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  middle: { flex: 1, minHeight: 0, alignItems: 'center', justifyContent: 'center' },
  logo: { width: 104, aspectRatio: 336 / 340 },
  greeting: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: '500',
    letterSpacing: -0.2,
    textAlign: 'center',
    marginTop: 16,
    paddingHorizontal: 24,
  },
  boxWrap: { paddingHorizontal: 10 },
  over: { flexDirection: 'row', alignItems: 'center', marginRight: 4, paddingLeft: 2, paddingBottom: 6 },
  start: { flex: 1, minWidth: 0, flexDirection: 'row' },
  inside: { gap: 2 },
  under: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingTop: 6, paddingHorizontal: 2 },
})
