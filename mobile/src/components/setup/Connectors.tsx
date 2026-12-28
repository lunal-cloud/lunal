import { router } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { Row, Section } from '@/components/Card'
import Icon from '@/components/Icon'
import { tightestLimit } from '@/components/Limits'
import { LogoTile } from '@/components/Logo'
import { openConnect } from '@/components/tasks/useAgentMenu'
import { Text, TextInput } from '@/components/Text'
import type { ConnectorInfo, Credential, CredentialKind, Sandbox } from '@/hooks/useProviders'
import { machineState } from '@/lib/machines'
import { noFocusRing, useColors } from '@/lib/theme'

/** Everything that can be connected, a row each: what is (it opens its keys, app/connector.tsx), then the rest (it opens the form). */
export default function Connectors({
  kind,
  catalog,
  credentials,
  sandboxes,
}: {
  kind: CredentialKind
  catalog: ConnectorInfo[]
  credentials: Credential[]
  sandboxes: Sandbox[]
}) {
  const c = useColors()
  const [query, setQuery] = useState('')
  const keysOf = (id: string) => credentials.filter((key) => key.kind === kind && key.provider === id)
  const q = query.trim().toLowerCase()
  const found = catalog.filter((item) =>
    [item.name, ...keysOf(item.id).map((key) => key.label)].some((text) => text.toLowerCase().includes(q)),
  )
  const connected = found.filter((item) => keysOf(item.id).length)
  const rest = found.filter((item) => !keysOf(item.id).length)
  const what = kind === 'AGENT' ? 'agents' : 'providers'

  return (
    <>
      {catalog.length > 6 && (
        <View style={[styles.search, { backgroundColor: c.wash, borderColor: c.border }]}>
          <Icon ios="magnifyingglass" md="search" size={17} color={c.fgSubtle} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={`Search ${what}`}
            placeholderTextColor={c.fgFaint}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            accessibilityLabel={`Search ${what}`}
            style={[styles.input, { color: c.foreground }]}
          />
        </View>
      )}
      {!found.length && <Text style={[styles.none, { color: c.fgSubtle }]}>No {what} match.</Text>}
      {connected.length > 0 && (
        <Section title="Connected">
          {connected.map((item, i) => {
            const status = statusOf(item, keysOf(item.id), sandboxes)
            return (
              <Row
                key={item.id}
                first={i === 0}
                title={item.name}
                line={status.text}
                lines={1}
                lineColor={status.failed ? c.danger : undefined}
                tile={<LogoTile id={item.id} name={item.name} />}
                onPress={() => router.push({ pathname: '/connector', params: { kind, provider: item.id } })}
              />
            )
          })}
        </Section>
      )}
      {rest.length > 0 && (
        <Section title={connected.length ? `More ${what}` : undefined}>
          {rest.map((item, i) => (
            <Row
              key={item.id}
              first={i === 0}
              title={item.name}
              line={item.description}
              lines={1}
              tile={<LogoTile id={item.id} name={item.name} />}
              chevron={false}
              right={<Icon ios="plus" md="add" size={17} color={c.fgSubtle} />}
              onPress={() => openConnect(kind, item.id)}
            />
          ))}
        </Section>
      )}
    </>
  )
}

/** One line on how a connected one is doing: a key that stopped working first, else its key, what runs on it and its tightest limit. */
const statusOf = (item: ConnectorInfo, keys: Credential[], sandboxes: Sandbox[]) => {
  if (keys.some((key) => key.status !== 'VALID'))
    return { failed: true, text: keys.length > 1 ? 'A key stopped working' : 'Its key stopped working' }
  const running = sandboxes.filter((sandbox) => sandbox.status === 'RUNNING' && keys.some((key) => key.id === sandbox.credentialId)).length
  const only = keys.length === 1 ? keys[0]! : undefined
  const machines = item.connect === 'pairing'
  const facts = [
    only ? only.label !== item.name && only.label : `${keys.length} ${machines ? 'machines' : 'keys'}`,
    only?.machine && machineState(only.machine),
    running > 0 && `${running} running`,
    only?.limits && (only.limits.blocked ? 'Limit reached' : tightestLimit(only.limits)),
  ].filter(Boolean)
  return { failed: false, text: facts.join(' · ') || `••••${only?.hint ?? ''}` }
}

const styles = StyleSheet.create({
  search: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    marginBottom: -8,
  },
  input: { flex: 1, height: 44, fontSize: 16, ...noFocusRing },
  none: { fontSize: 14, textAlign: 'center', paddingVertical: 24 },
})
