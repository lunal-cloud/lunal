import { useAuth, useUser } from '@clerk/expo'
import { reloadAppAsync } from 'expo'
import Constants from 'expo-constants'
import { Image } from 'expo-image'
import { router } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { type ComponentProps, type ReactNode, useState } from 'react'
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import { GitHubIcon, PlaceIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import { Row, Section, Tile } from '@/components/Card'
import Icon from '@/components/Icon'
import Logo from '@/components/Logo'
import Page from '@/components/Page'
import { PickRow } from '@/components/PickField'
import { Text } from '@/components/Text'
import { useBilling } from '@/hooks/useBilling'
import { useEnvironments } from '@/hooks/useEnvironments'
import { useGithubStatus } from '@/hooks/useGithub'
import { useDeleteAccount, useGetMe } from '@/hooks/useMe'
import {
  type ConnectorInfo,
  type CredentialKind,
  findModel,
  resolveModel,
  useAgentCatalog,
  useCredentials,
  useProviderCatalog,
  withKeyModels,
} from '@/hooks/useProviders'
import { usePurchases } from '@/hooks/usePurchases'
import { useRefresh } from '@/hooks/useRefresh'
import { useSettings } from '@/hooks/useSettings'
import { apiErrorMessage } from '@/lib/api'
import { confirmWithApple } from '@/lib/appleAccount'
import { themeById } from '@/lib/colorThemes'
import { confirmDestructive, notify } from '@/lib/feedback'
import { DISCORD, REPO } from '@/lib/community'
import { openPage, PRIVACY_URL, TERMS_URL } from '@/lib/legal'
import { ACCESS_OPTIONS, APPEARANCE_OPTIONS, useAccessMode, useAppearance, useColorTheme } from '@/lib/prefs'
import { useColors } from '@/lib/theme'

const SUPPORT_EMAIL = 'therinkit@gmail.com'
const SUPPORT_X = 'https://x.com/damngruz'

/** Settings: you, then a card per group, a line a row, each saying what it's on now. */
export default function Settings() {
  const c = useColors()
  const { data: me, refetch: refetchMe } = useGetMe()
  const github = useGithubStatus()
  const credentials = useCredentials()
  const environments = useEnvironments()
  const settings = useSettings()
  const billing = useBilling()
  const { canBuy } = usePurchases()
  const [access, setAccess] = useAccessMode()
  const [appearance] = useAppearance()
  const mode = APPEARANCE_OPTIONS.find((option) => option.value === appearance)!.label
  const theme = themeById(useColorTheme())
  const model = useDefaultModel()
  const refresh = useRefresh(refetchMe, github.refetch, credentials.refetch, environments.refetch, settings.refetch, billing.refetch)
  if (!me) return null
  const name = [me.firstName, me.lastName].filter(Boolean).join(' ')

  return (
    <Page refreshControl={refresh}>
      <View style={styles.profile}>
        {me.imageUrl ? (
          <Image source={me.imageUrl} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, styles.initial, { backgroundColor: c.washStrong }]}>
            <Text style={[styles.initialText, { color: c.foreground }]}>{(name || me.email).charAt(0).toUpperCase()}</Text>
          </View>
        )}
        <View style={styles.profileText}>
          {name ? (
            <Text numberOfLines={1} style={[styles.name, { color: c.foreground }]}>
              {name}
            </Text>
          ) : null}
          <Text numberOfLines={1} style={[styles.email, { color: c.fgMuted }]}>
            {me.email}
          </Text>
        </View>
      </View>

      {!me.onboardedAt && (
        <Section>
          <Row
            first
            title="Finish setting up"
            line="GitHub, an agent, a sandbox provider and an environment."
            tile={<IconTile ios="checklist" md="checklist" />}
            onPress={() => router.push('/onboarding')}
          />
        </Section>
      )}

      <Section title="Tasks">
        <Row
          first
          title="New tasks"
          value={model}
          tile={<IconTile ios="square.and.pencil" md="edit_square" />}
          onPress={() => router.push('/defaults')}
        />
        <PickRow
          label="Access"
          tile={<IconTile ios="hand.raised" md="back_hand" />}
          value={access}
          options={ACCESS_OPTIONS.map((option) => ({ id: option.value, label: option.label, detail: option.hint }))}
          onChange={(id) => setAccess(ACCESS_OPTIONS.find((option) => option.value === id)!.value)}
        />
      </Section>

      <Section title="Connections">
        <GithubRow status={github} />
        <ConnectorsRow kind="AGENT" />
        <ConnectorsRow kind="SANDBOX" />
        <Row
          title="Environments"
          value={environments.data ? String(environments.data.length || 'None yet') : undefined}
          tile={<IconTile ios="square.3.layers.3d" md="layers" />}
          onPress={() => router.push('/settings/environments')}
        />
      </Section>

      <Section title="App">
        <Row
          first
          title="Appearance"
          value={theme.id === 'lunal' ? mode : `${mode} · ${theme.name}`}
          tile={<IconTile ios="circle.lefthalf.filled" md="contrast" />}
          onPress={() => router.push('/settings/appearance')}
        />
        {/* A server without payments has no plans. */}
        {billing.data?.enabled ? (
          <Row
            title="Plan"
            value={billing.data.studentUntil ? 'Self-host · Student' : billing.data.licensed ? 'Self-host' : 'None yet'}
            tile={<IconTile ios="key" md="key" />}
            onPress={canBuy && !billing.data.licensed ? () => router.push('/plan') : undefined}
          />
        ) : null}
      </Section>

      {/* Ours only: development builds, and admins in the released app. */}
      {(__DEV__ || me.role === 'ADMIN') && (
        <Section title="Testing">
          <Row
            first
            title="Try onboarding"
            tile={<IconTile ios="play" md="play_arrow" />}
            onPress={() => router.push({ pathname: '/onboarding', params: { trial: '1' } })}
          />
        </Section>
      )}

      <View style={styles.help}>
        <Section title="Help">
          <Row
            first
            title="Send feedback"
            tile={<IconTile ios="bubble.left" md="chat_bubble" />}
            onPress={() => router.push({ pathname: '/feedback', params: { kind: 'FEEDBACK' } })}
          />
          <Row
            title="Report a bug"
            tile={<IconTile ios="ladybug" md="bug_report" />}
            onPress={() => router.push({ pathname: '/feedback', params: { kind: 'BUG' } })}
          />
          <Row title="Privacy Policy" tile={<IconTile ios="lock" md="lock" />} onPress={() => openPage(PRIVACY_URL)} />
          <Row title="Terms of Service" tile={<IconTile ios="doc.text" md="description" />} onPress={() => openPage(TERMS_URL)} />
        </Section>
        <View style={styles.links}>
          <LinkBox
            label="Email"
            hint={SUPPORT_EMAIL}
            icon={<Icon ios="envelope" md="mail" size={20} color={c.foreground} />}
            onPress={() => openLink(`mailto:${SUPPORT_EMAIL}`, `Write to ${SUPPORT_EMAIL}.`)}
          />
          <LinkBox label="Discord" icon={<PlaceIcon place="discord" size={20} color={c.foreground} />} onPress={() => openLink(DISCORD)} />
          <LinkBox label="X" icon={<PlaceIcon place="x" size={18} color={c.foreground} />} onPress={() => openLink(SUPPORT_X)} />
          <LinkBox
            label="GitHub"
            icon={<GitHubIcon size={20} color={c.foreground} />}
            onPress={() => void WebBrowser.openBrowserAsync(`https://github.com/${REPO}`)}
          />
        </View>
      </View>

      <View style={styles.end}>
        <SignOut />
        <DeleteAccount />
        <Text style={[styles.version, { color: c.fgFaint }]}>Lunal {Constants.expoConfig?.version ?? ''}</Text>
      </View>
    </Page>
  )
}

const openLink = (url: string, otherwise = 'Check your connection, then try again.') =>
  void Linking.openURL(url).catch(() => notify("Couldn't open that", otherwise))

/** The model a new task starts with, by name. */
function useDefaultModel() {
  const defaults = useSettings().data?.defaults
  const keys = useCredentials().data?.filter((key) => key.kind === 'AGENT' && key.status === 'VALID')
  const agents = useAgentCatalog().data
  const key = keys?.find((k) => k.id === defaults?.agentCredentialId) ?? keys?.[0]
  const agent = withKeyModels(
    agents?.find((a) => a.id === key?.provider),
    key,
  )
  if (!defaults || !agent) return undefined
  return findModel(agent.models, resolveModel(agent, defaults.model ?? ''))?.label ?? agent.name
}

function GithubRow({ status: { data, isError } }: { status: ReturnType<typeof useGithubStatus> }) {
  const c = useColors()
  const [value, color] = !data
    ? [isError ? "Couldn't check" : undefined, c.danger]
    : !data.configured
      ? ['Not set up']
      : !data.connected
        ? ['Connect']
        : data.needsReconnect
          ? ['Reconnect', c.danger]
          : data.installations.length
            ? [`@${data.account.login}`]
            : ['Choose repos']
  return (
    <Row
      first
      title="GitHub"
      value={value}
      valueColor={color}
      tile={
        <Tile>
          <GitHubIcon size={17} color={c.fgMuted} />
        </Tile>
      }
      onPress={() => router.push('/github')}
    />
  )
}

/** The most marks a row shows, before "+2". */
const MARKS = 4

/** Agents or sandboxes: the marks of those connected, or that a key needs a look. */
function ConnectorsRow({ kind }: { kind: CredentialKind }) {
  const c = useColors()
  const agents = useAgentCatalog().data
  const providers = useProviderCatalog().data
  const keys = useCredentials().data?.filter((key) => key.kind === kind)
  const catalog: ConnectorInfo[] = (kind === 'AGENT' ? agents : providers) ?? []
  const failed = keys?.some((key) => key.status !== 'VALID')
  const connected = [...new Set(keys?.map((key) => key.provider))]
  const names = connected.map((id) => catalog.find((item) => item.id === id)?.name ?? id)
  return (
    <Row
      title={kind === 'AGENT' ? 'Agents' : 'Sandboxes'}
      value={failed ? 'Needs a new key' : keys && !keys.length ? 'None yet' : undefined}
      valueColor={failed ? c.danger : undefined}
      tile={kind === 'AGENT' ? <IconTile ios="robot" md="smart_toy" /> : <IconTile ios="shippingbox" md="deployed_code" />}
      right={
        !failed && connected.length ? (
          <View accessible accessibilityLabel={names.join(', ')} style={styles.marks}>
            {connected.slice(0, MARKS).map((id) => (
              <Logo key={id} id={id} size={17} />
            ))}
            {connected.length > MARKS && <Text style={[styles.more, { color: c.fgMuted }]}>+{connected.length - MARKS}</Text>}
          </View>
        ) : undefined
      }
      onPress={() => router.push(kind === 'AGENT' ? '/settings/agents' : '/settings/sandboxes')}
    />
  )
}

function IconTile({ ios, md }: Pick<ComponentProps<typeof Icon>, 'ios' | 'md'>) {
  const c = useColors()
  return (
    <Tile>
      <Icon ios={ios} md={md} size={17} color={c.fgMuted} />
    </Tile>
  )
}

/** Somewhere outside the app, one of a few side by side. */
function LinkBox({ label, hint, icon, onPress }: { label: string; hint?: string; icon: ReactNode; onPress: () => void }) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={hint ? `${label}: ${hint}` : label}
      onPress={onPress}
      style={({ pressed }) => [styles.link, { backgroundColor: pressed ? c.washStrong : c.surface, borderColor: c.border }]}
    >
      <View style={styles.linkIcon}>{icon}</View>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.linkLabel, { color: c.fgMuted }]}>
        {label}
      </Text>
    </Pressable>
  )
}

function SignOut() {
  const { signOut } = useAuth()
  const [busy, setBusy] = useState(false)
  const leave = async () => {
    if (
      !(await confirmDestructive(
        'Sign out?',
        'Messages you haven’t sent are removed from this phone. Your tasks keep running.',
        'Sign out',
      ))
    )
      return
    setBusy(true)
    try {
      await signOut()
    } catch (error) {
      notify("Couldn't sign out", apiErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return <Button label="Sign out" variant="danger" loading={busy} onPress={() => void leave()} />
}

function DeleteAccount() {
  const { signOut } = useAuth()
  const { user } = useUser()
  const remove = useDeleteAccount()
  const [busy, setBusy] = useState(false)
  const leave = async () => {
    if (
      !(await confirmDestructive(
        'Delete your account?',
        'Your tasks, environments, keys, saved work and running sandboxes are deleted for good, along with your plan. This can’t be undone.',
        'Delete account',
      ))
    )
      return
    setBusy(true)
    // Apple wants its sign-in ended too, which takes a code from its own sheet. Closing that keeps the account.
    const apple = user?.externalAccounts.some((account) => account.provider === 'apple') ? await confirmWithApple() : undefined
    if (apple?.canceled) return setBusy(false)
    try {
      await remove.mutateAsync(apple?.code)
    } catch (error) {
      setBusy(false)
      return notify("Couldn't delete your account", apiErrorMessage(error))
    }
    // The session went with the account: if Clerk can't end it, starting over finds it gone.
    await signOut().catch(() => reloadAppAsync())
  }
  return <Button label="Delete account" variant="ghost" loading={busy} onPress={() => void leave()} />
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 4, paddingTop: 4 },
  avatar: { width: 56, height: 56, borderRadius: 13 },
  initial: { alignItems: 'center', justifyContent: 'center' },
  initialText: { fontSize: 22, fontWeight: '600' },
  profileText: { flex: 1, gap: 2 },
  name: { fontSize: 20, fontWeight: '600', letterSpacing: -0.3 },
  email: { fontSize: 14 },
  marks: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  more: { fontSize: 13 },
  help: { gap: 8 },
  links: { flexDirection: 'row', gap: 8 },
  link: {
    flex: 1,
    height: 68,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  linkIcon: { height: 20, justifyContent: 'center' },
  linkLabel: { fontSize: 12, fontWeight: '500' },
  end: { gap: 14 },
  version: { fontSize: 12.5, textAlign: 'center' },
})
