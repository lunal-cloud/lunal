import { router, Stack, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import Button from '@/components/Button'
import EmptyState from '@/components/EmptyState'
import { HeaderButton } from '@/components/AppHeader'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import Loader from '@/components/Loader'
import { LogoTile } from '@/components/Logo'
import Page from '@/components/Page'
import PickField from '@/components/PickField'
import Segmented from '@/components/Segmented'
import { Copy } from '@/components/tasks/TimelineRow'
import { Text } from '@/components/Text'
import TextField from '@/components/TextField'
import {
  type ConnectorInfo,
  type Credential,
  type CredentialKind,
  type SubscriptionLogin,
  useAgentCatalog,
  useConnectProvider,
  useCredentials,
  useProviderCatalog,
  useUpdateCredential,
} from '@/hooks/useProviders'
import { apiErrorMessage } from '@/lib/api'
import { haptics } from '@/lib/feedback'
import { monoFont, useColors } from '@/lib/theme'

/** Connects an agent or a sandbox provider with a key; with `credential`, saves a new key over that one. */
export default function Connect() {
  const { kind, provider, credential } = useLocalSearchParams<{ kind: CredentialKind; provider: string; credential?: string }>()
  const c = useColors()
  const agents = useAgentCatalog()
  const providers = useProviderCatalog()
  const credentials = useCredentials()
  const catalog = kind === 'AGENT' ? agents : providers
  const connector = catalog.data?.find((item) => item.id === provider)
  const saved = credential ? credentials.data?.find((item) => item.id === credential) : undefined

  return (
    <>
      <Stack.Screen
        options={{
          title:
            connector?.connect === 'pairing'
              ? connector.name
              : connector
                ? credential
                  ? `Update ${connector.name} key`
                  : `Connect ${connector.name}`
                : '',
          headerLeft: () => (
            <HeaderButton label="Close" onPress={() => router.back()}>
              <Icon ios="xmark" md="close" size={17} color={c.foreground} />
            </HeaderButton>
          ),
        }}
      />
      {connector?.connect === 'pairing' ? (
        <EmptyState
          ios="desktopcomputer"
          md="computer"
          title="Pair it from a computer"
          line="Open Lunal in a browser, go to Sandboxes, and choose Add machine, or Pair again in the machine's menu."
        />
      ) : connector && (!credential || saved) ? (
        <KeyForm connector={connector} kind={kind} credential={saved} />
      ) : catalog.isLoading || credentials.isLoading ? (
        <Loader />
      ) : (
        <EmptyState ios="exclamationmark.circle" md="error" title="Couldn't load this" line="Close it and try again." />
      )}
    </>
  )
}

function KeyForm({ connector, kind, credential }: { connector: ConnectorInfo; kind: CredentialKind; credential?: Credential }) {
  const c = useColors()
  const subscription = connector.subscription
  const [mode, setMode] = useState<'subscription' | 'apiKey'>(subscription ? 'subscription' : 'apiKey')
  const [label, setLabel] = useState(credential?.label ?? '')
  // Choices start on their first option, so they're never sent empty.
  const initial = () => Object.fromEntries(connector.fields.flatMap((f) => (f.options?.length ? [[f.key, f.options[0]!.value]] : [])))
  const [values, setValues] = useState<Record<string, string>>(initial)
  const set = (key: string, value: string) => setValues((all) => ({ ...all, [key]: value }))
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  const connect = useConnectProvider()
  const update = useUpdateCredential()
  const pending = connect.isPending || update.isPending

  const plan = mode === 'subscription' ? subscription : undefined
  // A field for one choice only (a custom endpoint's address) shows while that one is picked.
  const form = (plan ? [plan.field] : connector.fields).filter(
    (f) => !f.showWhen || f.showWhen.values.includes(values[f.showWhen.field] ?? ''),
  )
  const missing = form.some((f) => f.required && !values[f.key]?.trim())
  // A picked option has its own keys page, or none (a custom endpoint). Other choices (a region) have no say.
  const picked = connector.fields
    .filter((f) => f.options?.some((option) => option.keysUrl))
    .flatMap((f) => f.options?.find((option) => option.value === values[f.key]) ?? [])[0]
  const keysUrl = plan ? undefined : picked ? picked.keysUrl : connector.keysUrl

  const submit = async () => {
    if (missing || pending) return
    setError(null)
    const fields = Object.fromEntries(form.flatMap((f) => (values[f.key]?.trim() ? [[f.key, values[f.key]!.trim()]] : [])))
    try {
      if (credential) await update.mutateAsync({ id: credential.id, label: label.trim() || undefined, fields })
      else await connect.mutateAsync({ kind, provider: connector.id, label: label.trim() || undefined, fields })
      haptics.success()
      router.back()
    } catch (cause) {
      haptics.error()
      setError(apiErrorMessage(cause, `Couldn't connect ${connector.name}.`))
    }
  }

  return (
    <Page style={styles.page}>
      <View style={styles.head}>
        <LogoTile id={connector.id} name={connector.name} />
        <Text style={[styles.about, { color: c.fgMuted }]}>{connector.description}</Text>
      </View>

      <TextField
        label="Name"
        optional
        value={label}
        onChangeText={setLabel}
        maxLength={60}
        placeholder={connector.name}
        hint="Shown in your list, like “Personal” or “Work”."
        autoCapitalize="words"
      />

      {subscription && (
        <View style={styles.field}>
          <Text style={[styles.label, { color: c.fgMuted }]}>Connect with</Text>
          <Segmented
            label="Connect with"
            value={mode}
            options={[
              { value: 'subscription', label: subscription.label },
              { value: 'apiKey', label: 'API key' },
            ]}
            onChange={(next) => {
              setMode(next)
              // Both ways may share a field: a token isn't carried over as a key.
              setValues(initial())
              setError(null)
            }}
          />
        </View>
      )}
      {plan && <Commands plan={plan} />}

      {form.map((field) =>
        field.options ? (
          <PickField
            key={field.key}
            label={field.label}
            hint={field.help}
            value={values[field.key] ?? ''}
            options={field.options.map((option) => ({ id: option.value, label: option.label }))}
            onChange={(value) => set(field.key, value)}
          />
        ) : (
          <TextField
            key={field.key}
            label={field.label}
            hint={field.help}
            optional={!field.required}
            mono
            // A long sign-in can't be masked in a field of several lines: it's kept to one.
            secureTextEntry={(field.secret || field.long) && !shown[field.key]}
            autoComplete="off"
            textContentType="none"
            placeholder={field.placeholder}
            value={values[field.key] ?? ''}
            onChangeText={(value) => set(field.key, value)}
            returnKeyType="done"
            right={
              field.secret || field.long ? (
                <IconButton
                  label={shown[field.key] ? `Hide ${field.label}` : `Show ${field.label}`}
                  ios={shown[field.key] ? 'eye.slash' : 'eye'}
                  md={shown[field.key] ? 'visibility_off' : 'visibility'}
                  onPress={() => setShown((all) => ({ ...all, [field.key]: !all[field.key] }))}
                />
              ) : undefined
            }
          />
        ),
      )}

      {keysUrl ? (
        <Text
          accessibilityRole="link"
          onPress={() => void WebBrowser.openBrowserAsync(keysUrl)}
          style={[styles.link, { color: c.foreground, textDecorationColor: c.borderStrong }]}
        >
          Get your API key
        </Text>
      ) : null}

      {error && (
        <Text accessibilityRole="alert" style={[styles.error, { color: c.danger, backgroundColor: c.dangerSoft }]}>
          {error}
        </Text>
      )}
      <Button label={credential ? 'Save new key' : 'Connect'} loading={pending} disabled={missing} onPress={() => void submit()} />
      <Text style={[styles.note, { color: c.fgSubtle }]}>
        We check the key before saving and store it encrypted.{' '}
        {kind === 'SANDBOX'
          ? `Sandboxes run and bill on your ${connector.name} account.`
          : plan
            ? `${connector.name} runs inside your sandboxes and uses your plan's limits.`
            : `${connector.name} runs inside your sandboxes and bills to this key.`}
      </Text>
    </Page>
  )
}

const MANAGERS = {
  npm: { install: 'npm install -g', once: 'npx' },
  pnpm: { install: 'pnpm add -g', once: 'pnpm dlx' },
  yarn: { install: 'yarn global add', once: 'yarn dlx' },
  bun: { install: 'bun add -g', once: 'bunx' },
}
type Manager = keyof typeof MANAGERS

/** What prints a plan's token. It's run on a computer, so it's there to copy or read across. */
function Commands({ plan }: { plan: SubscriptionLogin }) {
  const c = useColors()
  const [manager, setManager] = useState<Manager>('npm')
  const commands = plan.npmPackage
    ? [`${MANAGERS[manager].install} ${plan.npmPackage}`, plan.command]
    : [`${MANAGERS[manager].once} ${plan.command}`]
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: c.fgMuted }]}>
        Run this in a terminal on your computer, sign in, then paste {plan.field.long ? 'what it prints' : 'the token'} below
      </Text>
      <Segmented
        label="Package manager"
        value={manager}
        options={(Object.keys(MANAGERS) as Manager[]).map((name) => ({ value: name, label: name }))}
        onChange={setManager}
      />
      <View style={[styles.commands, { backgroundColor: c.wash, borderColor: c.border }]}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.lines}>
          <Text selectable style={[styles.command, { color: c.foreground }]}>
            {commands.join('\n')}
          </Text>
        </ScrollView>
        <Copy text={commands.join('\n')} label="Copy commands" />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  page: { gap: 18, paddingTop: 12 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  about: { flex: 1, fontSize: 14, lineHeight: 19 },
  field: { gap: 7 },
  label: { fontSize: 13, fontWeight: '500', lineHeight: 18 },
  link: { fontSize: 14, fontWeight: '500', textDecorationLine: 'underline', alignSelf: 'flex-start' },
  error: { fontSize: 13.5, lineHeight: 19, borderRadius: 10, overflow: 'hidden', paddingHorizontal: 12, paddingVertical: 10 },
  note: { fontSize: 12.5, lineHeight: 18 },
  commands: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingRight: 8 },
  lines: { paddingHorizontal: 12, paddingVertical: 11 },
  command: { fontFamily: monoFont, fontSize: 13, lineHeight: 21 },
})
