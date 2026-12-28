import { router, Stack, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { StyleSheet, View } from 'react-native'
import Button from '@/components/Button'
import { Row, Section } from '@/components/Card'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import Limits, { limitsAge, planName } from '@/components/Limits'
import Loader from '@/components/Loader'
import { LogoTile } from '@/components/Logo'
import Page from '@/components/Page'
import { showActions } from '@/components/Sheet'
import { Text } from '@/components/Text'
import {
  type ConnectorInfo,
  type Credential,
  type CredentialKind,
  useActiveSandboxes,
  useAgentCatalog,
  useCredentials,
  machineLabel,
  useDeleteCredential,
  useProviderCatalog,
  useVerifyCredential,
} from '@/hooks/useProviders'
import { useRefresh } from '@/hooks/useRefresh'
import { apiErrorCode, apiErrorMessage } from '@/lib/api'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { machineState } from '@/lib/machines'
import { monoFont, useColors } from '@/lib/theme'

/** The key form (app/connect.tsx): a new key, or one in place of `credential`. */
const openForm = (kind: CredentialKind, provider: string, credential?: string) =>
  router.push({ pathname: '/connect', params: { kind, provider, credential } })

/** One agent or sandbox provider: its keys, how much of each is used, and what can be done with them. */
export default function Connector() {
  const { kind, provider } = useLocalSearchParams<{ kind: CredentialKind; provider: string }>()
  const c = useColors()
  const agents = useAgentCatalog()
  const providers = useProviderCatalog()
  const credentials = useCredentials()
  const sandboxes = useActiveSandboxes()
  const refresh = useRefresh(credentials.refetch)
  const catalog = kind === 'AGENT' ? agents : providers
  const connector = catalog.data?.find((item) => item.id === provider)

  if (!connector || !credentials.data) {
    return catalog.isLoading || credentials.isLoading ? (
      <Loader />
    ) : (
      <EmptyState ios="exclamationmark.circle" md="error" title="Couldn't load this" line="Go back and try again." />
    )
  }
  const keys = credentials.data.filter((key) => key.kind === kind && key.provider === provider)
  const pairs = connector.connect === 'pairing'
  return (
    <>
      <Stack.Screen options={{ title: connector.name }} />
      <Page refreshControl={refresh}>
        <View style={styles.head}>
          <LogoTile id={connector.id} name={connector.name} />
          <Text style={[styles.about, { color: c.fgMuted }]}>{connector.description}</Text>
        </View>
        {keys.length > 0 && (
          <Section title={`${pairs ? 'Machine' : 'Key'}${keys.length > 1 ? 's' : ''}`}>
            {keys.map((key, i) => (
              <Key
                key={key.id}
                first={i === 0}
                credential={key}
                connector={connector}
                running={(sandboxes.data ?? []).filter((sandbox) => sandbox.credentialId === key.id).length}
              />
            ))}
          </Section>
        )}
        <Button
          variant={keys.length ? 'secondary' : 'primary'}
          label={pairs ? 'Add machine' : keys.length ? 'Add another key' : 'Connect'}
          icon={keys.length ? <Icon ios="plus" md="add" size={16} color={c.foreground} /> : undefined}
          onPress={() => openForm(kind, provider)}
        />
        <Section>
          <Row
            first
            title="Website"
            value={connector.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '')}
            chevron={false}
            right={<Icon ios="arrow.up.right" md="open_in_new" size={13} color={c.fgFaint} />}
            onPress={() => void WebBrowser.openBrowserAsync(connector.website)}
          />
        </Section>
      </Page>
    </>
  )
}

/** A key, or a machine of the user's own: how it is, what its account has left, and (⋯) what can be done with it. */
function Key({
  credential,
  connector,
  running,
  first,
}: {
  credential: Credential
  connector: ConnectorInfo
  running: number
  first: boolean
}) {
  const c = useColors()
  const verify = useVerifyCredential()
  const remove = useDeleteCredential()
  const valid = credential.status === 'VALID'
  const agent = credential.kind === 'AGENT'
  const limits = credential.limits
  /** Paired, with no key to show or replace. */
  const machine = credential.machine
  const replace = () => openForm(credential.kind, connector.id, credential.id)

  const check = async () => {
    try {
      const result = await verify.mutateAsync(credential.id)
      if (result.status === 'VALID') return haptics.success()
      haptics.error()
      notify(`${connector.name} rejected this key`, 'Replace it with a new one.')
    } catch (error) {
      haptics.error()
      notify(machine ? `Couldn't reach ${credential.label}` : `Couldn't check ${connector.name}`, apiErrorMessage(error))
    }
  }
  const destroy = async () => {
    const stops = running ? `This also stops ${running} running sandbox${running === 1 ? '' : 'es'} on ${connector.name}. ` : ''
    if (
      !(await confirmDestructive(
        `Remove “${credential.label}”?`,
        machine
          ? machine.online
            ? 'Its containers are deleted, with any work in them that wasn’t pushed.'
            : 'It’s offline, so its containers stay on it, and its tasks can’t use them any more. They’re stopped when its worker is back. To delete them, run `npx lunal-cli@latest worker remove` on it. To keep its tasks, use Pair again instead.'
          : `${stops}Tasks using this ${connector.name} key won't start until you add another.`,
        'Remove',
      ))
    )
      return
    remove.mutate(
      { id: credential.id, destroySandboxes: running > 0 },
      {
        onError: (error) => {
          haptics.error()
          notify(
            apiErrorCode(error) === 'credential_in_use' ? 'Sandboxes are still running' : `Couldn't remove ${credential.label}`,
            apiErrorMessage(error),
          )
        },
      },
    )
  }
  const options = () =>
    showActions(credential.label, [
      {
        label: machine ? 'Check connection' : agent ? 'Check key and usage' : 'Check key',
        icon: <Icon ios="arrow.clockwise" md="refresh" color={c.fgMuted} />,
        onPress: () => void check(),
      },
      ...(machine
        ? [{ label: 'Pair again', icon: <Icon ios="link" md="link" color={c.fgMuted} />, onPress: replace }]
        : [
            {
              label: 'Show key',
              icon: <Icon ios="eye" md="visibility" color={c.fgMuted} />,
              onPress: () => router.push({ pathname: '/reveal', params: { id: credential.id } }),
            },
            { label: 'Replace key', icon: <Icon ios="key" md="key" color={c.fgMuted} />, onPress: replace },
          ]),
      {
        label: 'Remove',
        icon: <Icon ios="trash" md="delete" color={c.danger} />,
        destructive: true,
        separated: true,
        onPress: () => void destroy(),
      },
    ])

  const facts = [
    machine && machineLabel(machine),
    machine && machineState(machine),
    limits?.plan && `${planName(limits.plan)} plan`,
    running > 0 && `${running} sandbox${running === 1 ? '' : 'es'}`,
    limits && `Updated ${limitsAge(limits)}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <View style={[styles.key, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }]}>
      <View style={styles.top}>
        <View style={[styles.dot, { backgroundColor: !valid ? c.danger : machine?.online === false ? c.fgFaint : c.success }]} />
        <Text numberOfLines={1} style={[styles.label, { color: c.foreground }]}>
          {credential.label}
        </Text>
        {!machine && <Text style={[styles.hint, { color: c.fgSubtle }]}>••••{credential.hint}</Text>}
        <IconButton label={`${credential.label} options`} ios="ellipsis" md="more_horiz" loading={verify.isPending} onPress={options} />
      </View>
      {valid ? (
        facts ? (
          <Text style={[styles.line, { color: c.fgSubtle }]}>{facts}</Text>
        ) : null
      ) : (
        <>
          <Text style={[styles.line, { color: c.danger }]}>{credential.lastError || 'This key stopped working.'}</Text>
          <View style={styles.fix}>
            <Button small label={machine ? 'Pair again' : 'Replace key'} onPress={replace} />
          </View>
        </>
      )}
      {limits && (limits.windows.length > 0 || limits.credits || limits.blocked) ? (
        <View style={styles.limits}>
          <Limits limits={limits} />
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  about: { flex: 1, fontSize: 14, lineHeight: 19 },
  key: { paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 14 },
  top: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10, marginRight: -8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: { flex: 1, fontSize: 15, fontWeight: '500' },
  hint: { fontFamily: monoFont, fontSize: 12.5 },
  line: { fontSize: 13, lineHeight: 18 },
  fix: { alignSelf: 'flex-start', marginTop: 10 },
  limits: { marginTop: 14 },
})
